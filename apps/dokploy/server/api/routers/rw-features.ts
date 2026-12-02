import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
	createApplication,
	createCompose,
	createDomain,
	createMount,
	createPort,
	findApplicationById,
	findComposeById,
	findEnvironmentById,
	findProjectById,
	findServerById,
	generateSSHKey,
	generateTraefikMeDomain,
	getWebServerSettings,
	IS_CLOUD,
	updateApplication,
	updateCompose,
} from "@skyline/server";
import { db } from "@skyline/server/db";
import { ports, sshKeys } from "@skyline/server/db/schema";
import {
	addNewService,
	checkPermission,
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@skyline/server/services/permission";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
	BUCKET_REGION,
	BUCKET_SERVICE,
	bucketComposeFile,
	FN_CODE_KEY,
	FN_TEMPLATES,
	FUNCTION_IMAGE,
	FUNCTION_PORT,
	FUNCTION_START,
	parseEnv,
	RW_MARK,
	randomName,
	rwKindOf,
	SANDBOX_IMAGE,
	SANDBOX_PORT_RANGE,
	SANDBOX_START,
	SSH_KEY_RE,
	setEnvLine,
	toB64,
} from "@/lib/rw-features";
import { protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import type { DeploymentJob } from "@/server/queues/queue-types";
import { myQueue } from "@/server/queues/queueSetup";
import {
	type S3Target,
	S3Error,
	s3Delete,
	s3EnsureBucket,
	s3List,
	s3Presign,
	s3Put,
	s3Usage,
} from "@/server/utils/rw-s3";

type Ctx = Parameters<typeof checkServiceAccess>[0];

const slugify = (s: string) =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 40)
		.replace(/-$/, "");

const randomKey = (n: number, alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") =>
	Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join("");

async function assertCanCreate(ctx: Ctx, environmentId: string) {
	const environment = await findEnvironmentById(environmentId);
	const project = await findProjectById(environment.projectId);
	await checkServiceAccess(ctx, project.projectId, "create");
	if (project.organizationId !== ctx.session.activeOrganizationId) {
		throw new TRPCError({ code: "UNAUTHORIZED", message: "You are not authorized to access this project" });
	}
	const settings = await getWebServerSettings();
	if (IS_CLOUD || settings?.remoteServersOnly) {
		throw new TRPCError({ code: "BAD_REQUEST", message: "This server only deploys to remote servers; create the service from the classic dashboard" });
	}
}

async function generatedHost(appName: string, ownerId: string) {
	const host = await generateTraefikMeDomain(appName, ownerId);
	// Same rule as the fork's "Generate domain" button: our own wildcard gets HTTPS, sslip.io stays HTTP.
	const https = !host.includes("sslip.io");
	return { host, https, certificateType: https ? ("letsencrypt" as const) : ("none" as const) };
}

type DeployTarget = { applicationId: string; applicationType: "application" } | { composeId: string; applicationType: "compose" };

async function queueDeploy(target: DeployTarget, titleLog: string) {
	const job = { ...target, titleLog, descriptionLog: "", type: "deploy", server: false } as DeploymentJob;
	await myQueue.add("deployments", job, { removeOnComplete: true, removeOnFail: true });
}

async function bucketOf(ctx: Ctx, composeId: string, permissions: Parameters<typeof checkServicePermissionAndAccess>[2]) {
	await checkServicePermissionAndAccess(ctx, composeId, permissions);
	const comp = await findComposeById(composeId);
	if (rwKindOf(comp) !== "bucket") throw new TRPCError({ code: "BAD_REQUEST", message: "This service is not a bucket" });
	const env = parseEnv(comp.env);
	const domain = comp.domains.find((d) => d.serviceName === BUCKET_SERVICE) ?? comp.domains[0];
	const base = {
		accessKey: env.MINIO_ROOT_USER ?? "",
		secretKey: env.MINIO_ROOT_PASSWORD ?? "",
		bucket: env.BUCKET_NAME ?? "",
		region: BUCKET_REGION,
	};
	const publicEndpoint = domain ? `${domain.https ? "https" : "http"}://${domain.host}` : null;
	// Inside the Dokploy container the stack is reachable over dokploy-network without the public hairpin.
	const internalEndpoint = !comp.serverId && existsSync("/.dockerenv") ? `http://${comp.appName}-${BUCKET_SERVICE}-1:9000` : null;
	return { comp, base, publicEndpoint, internalEndpoint };
}

async function withBucket<T>(b: Awaited<ReturnType<typeof bucketOf>>, fn: (t: S3Target) => Promise<T>) {
	const endpoints = [b.internalEndpoint, b.publicEndpoint].filter((e): e is string => !!e);
	if (!endpoints.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The bucket has no domain" });
	let last: unknown;
	for (const endpoint of endpoints) {
		try {
			return await fn({ ...b.base, endpoint });
		} catch (e) {
			if (e instanceof S3Error && e.status !== 502 && e.status !== 503 && e.status !== 404) {
				throw new TRPCError({ code: "BAD_REQUEST", message: `${e.code}: ${e.message}` });
			}
			last = e;
		}
	}
	const msg = last instanceof Error ? last.message : String(last);
	throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The bucket is not reachable yet, it may still be starting (${msg})` });
}

const publicTarget = (b: Awaited<ReturnType<typeof bucketOf>>): S3Target => {
	if (!b.publicEndpoint) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The bucket has no domain" });
	return { ...b.base, endpoint: b.publicEndpoint };
};

const keyInput = z.string().min(1).max(1024).refine((k) => !k.startsWith("/") && !k.includes(".."), "Invalid object key");

function fingerprint(pub: string) {
	const blob = pub.split(/\s+/)[1] ?? "";
	return `SHA256:${createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64").replace(/=+$/, "")}`;
}

async function sshHost(serverId: string | null) {
	if (serverId) return (await findServerById(serverId)).ipAddress;
	if (process.env.NODE_ENV === "development") return "localhost";
	return (await getWebServerSettings())?.serverIp || "localhost";
}

export const rwFeatureProcedures = {
	createBucket: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1), name: z.string().trim().max(50).optional(), deploy: z.boolean().default(true) }))
		.mutation(async ({ input, ctx }) => {
			await assertCanCreate(ctx, input.environmentId);
			const name = input.name || randomName();
			const bucket = (slugify(name) || "bucket").slice(0, 50).replace(/-+$/, "").padEnd(3, "0");
			const comp = await createCompose({
				name,
				appName: bucket,
				description: `${RW_MARK.bucket} S3-compatible object storage`,
				environmentId: input.environmentId,
				composeType: "docker-compose",
				sourceType: "raw",
				composeFile: bucketComposeFile(),
			});
			await updateCompose(comp.composeId, {
				env: [`MINIO_ROOT_USER=${randomKey(20)}`, `MINIO_ROOT_PASSWORD=${randomKey(40, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")}`, `BUCKET_NAME=${bucket}`].join("\n"),
			});
			await addNewService(ctx, comp.composeId);
			const dom = await generatedHost(comp.appName, ctx.user.ownerId);
			await createDomain({ ...dom, port: 9000, path: "/", composeId: comp.composeId, serviceName: BUCKET_SERVICE, domainType: "compose" });
			await audit(ctx, { action: "create", resourceType: "service", resourceId: comp.composeId, resourceName: comp.appName });
			if (input.deploy) await queueDeploy({ composeId: comp.composeId, applicationType: "compose" }, "Create bucket");
			return { composeId: comp.composeId, name, bucket };
		}),

	bucketInfo: protectedProcedure.input(z.object({ composeId: z.string().min(1) })).query(async ({ input, ctx }) => {
		const b = await bucketOf(ctx, input.composeId, { service: ["read"], envVars: ["read"] });
		return {
			name: b.comp.name,
			bucket: b.base.bucket,
			region: b.base.region,
			endpoint: b.publicEndpoint,
			accessKeyId: b.base.accessKey,
			secretAccessKey: b.base.secretKey,
			status: b.comp.composeStatus,
			createdAt: b.comp.createdAt,
		};
	}),

	bucketUsage: protectedProcedure.input(z.object({ composeId: z.string().min(1) })).query(async ({ input, ctx }) => {
		const b = await bucketOf(ctx, input.composeId, { service: ["read"] });
		return withBucket(b, (t) => s3Usage(t));
	}),

	bucketFiles: protectedProcedure
		.input(z.object({ composeId: z.string().min(1), prefix: z.string().max(1024).default("") }))
		.query(async ({ input, ctx }) => {
			const b = await bucketOf(ctx, input.composeId, { service: ["read"] });
			return withBucket(b, async (t) => {
				await s3EnsureBucket(t);
				return s3List(t, input.prefix);
			});
		}),

	bucketUploadUrl: protectedProcedure
		.input(z.object({ composeId: z.string().min(1), key: keyInput, contentType: z.string().max(200).optional() }))
		.mutation(async ({ input, ctx }) => {
			const b = await bucketOf(ctx, input.composeId, { service: ["create"] });
			return { url: s3Presign(publicTarget(b), "PUT", input.key, 900) };
		}),

	// Fallback when the browser cannot reach the bucket domain directly (CORS, mixed content).
	bucketUpload: protectedProcedure
		.input(z.object({ composeId: z.string().min(1), key: keyInput, contentBase64: z.string().max(40 * 1024 * 1024), contentType: z.string().max(200).optional() }))
		.mutation(async ({ input, ctx }) => {
			const b = await bucketOf(ctx, input.composeId, { service: ["create"] });
			await withBucket(b, (t) => s3Put(t, input.key, Buffer.from(input.contentBase64, "base64"), input.contentType || "application/octet-stream"));
			return true;
		}),

	bucketDownloadUrl: protectedProcedure
		.input(z.object({ composeId: z.string().min(1), key: keyInput }))
		.mutation(async ({ input, ctx }) => {
			const b = await bucketOf(ctx, input.composeId, { service: ["read"] });
			const file = input.key.split("/").pop() ?? "download";
			return { url: s3Presign(publicTarget(b), "GET", input.key, 900, { "response-content-disposition": `attachment; filename="${file.replace(/"/g, "")}"` }) };
		}),

	bucketDelete: protectedProcedure
		.input(z.object({ composeId: z.string().min(1), keys: z.array(keyInput).min(1).max(200) }))
		.mutation(async ({ input, ctx }) => {
			const b = await bucketOf(ctx, input.composeId, { service: ["delete"] });
			return withBucket(b, async (t) => {
				let deleted = 0;
				for (const key of input.keys) {
					if (!key.endsWith("/")) {
						await s3Delete(t, key);
						deleted++;
						continue;
					}
					let token: string | undefined;
					do {
						const page = await s3List(t, key, "", token);
						for (const o of page.objects) {
							await s3Delete(t, o.key);
							deleted++;
						}
						token = page.truncated ? page.nextToken : undefined;
					} while (token);
				}
				return { deleted };
			});
		}),

	createFunction: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1), name: z.string().trim().max(50).optional(), template: z.enum(["rest", "jsx", "cron"]).default("rest"), deploy: z.boolean().default(true) }))
		.mutation(async ({ input, ctx }) => {
			await assertCanCreate(ctx, input.environmentId);
			const tpl = FN_TEMPLATES[input.template];
			const name = input.name || "function-bun";
			const app = await createApplication({
				name,
				appName: slugify(name) || "function",
				description: `${RW_MARK.function} Bun function`,
				environmentId: input.environmentId,
				sourceType: "docker",
			});
			await addNewService(ctx, app.applicationId);
			await updateApplication(app.applicationId, {
				sourceType: "docker",
				dockerImage: FUNCTION_IMAGE,
				command: "/bin/sh -c",
				args: [FUNCTION_START],
				env: `PORT=${FUNCTION_PORT}\n${FN_CODE_KEY}=${toB64(tpl.code)}`,
				applicationStatus: "idle",
			});
			let url: string | null = null;
			if (tpl.http) {
				const dom = await generatedHost(app.appName, ctx.user.ownerId);
				const d = await createDomain({ ...dom, port: FUNCTION_PORT, path: "/", applicationId: app.applicationId, domainType: "application" });
				url = `${d.https ? "https" : "http"}://${d.host}`;
			}
			await audit(ctx, { action: "create", resourceType: "service", resourceId: app.applicationId, resourceName: app.appName });
			if (input.deploy) await queueDeploy({ applicationId: app.applicationId, applicationType: "application" }, "Create function");
			return { applicationId: app.applicationId, url };
		}),

	saveFunctionCode: protectedProcedure
		.input(z.object({ applicationId: z.string().min(1), code: z.string().max(96 * 1024) }))
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, { envVars: ["write"] });
			const app = await findApplicationById(input.applicationId);
			if (rwKindOf(app) !== "function") throw new TRPCError({ code: "BAD_REQUEST", message: "This service is not a function" });
			await updateApplication(input.applicationId, { env: setEnvLine(app.env, FN_CODE_KEY, toB64(input.code)) });
			await audit(ctx, { action: "update", resourceType: "application", resourceId: app.applicationId, resourceName: app.appName });
			return true;
		}),

	// The function code prompt, backed by the organization's own AI provider (Settings > AI).
	createSandbox: protectedProcedure
		.input(
			z.object({
				environmentId: z.string().min(1),
				deploy: z.boolean().default(true),
				name: z.string().trim().max(50).optional(),
				user: z
					.string()
					.regex(/^[a-z_][a-z0-9_-]{0,31}$/, "Lowercase letters, digits, - and _ only")
					.refine((u) => u !== "root", "root logins are disabled")
					.default("sandbox"),
				sshKeyIds: z.array(z.string()).default([]),
				publicKeys: z.string().max(20000).default(""),
				generate: z.boolean().default(false),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await assertCanCreate(ctx, input.environmentId);
			const keys: string[] = [];
			if (input.sshKeyIds.length) {
				const rows = await db.query.sshKeys.findMany({
					where: and(inArray(sshKeys.sshKeyId, input.sshKeyIds), eq(sshKeys.organizationId, ctx.session.activeOrganizationId)),
					columns: { publicKey: true },
				});
				keys.push(...rows.map((r) => r.publicKey.trim().replace(/["$`\\]/g, "")));
			}
			for (const line of input.publicKeys.split("\n").map((l) => l.trim()).filter(Boolean)) {
				if (!SSH_KEY_RE.test(line)) throw new TRPCError({ code: "BAD_REQUEST", message: `Not an SSH public key: ${line.slice(0, 40)}…` });
				keys.push(line);
			}
			let privateKey: string | null = null;
			if (input.generate) {
				const pair = await generateSSHKey("ed25519");
				privateKey = pair.privateKey;
				keys.push(pair.publicKey.trim());
			}
			if (!keys.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Add at least one SSH public key" });

			const used = new Set((await db.select({ p: ports.publishedPort }).from(ports)).map((r) => r.p));
			let publishedPort = 0;
			for (let p = SANDBOX_PORT_RANGE[0]; p <= SANDBOX_PORT_RANGE[1]; p++) {
				if (!used.has(p)) {
					publishedPort = p;
					break;
				}
			}
			if (!publishedPort) throw new TRPCError({ code: "CONFLICT", message: `No free SSH port between ${SANDBOX_PORT_RANGE[0]} and ${SANDBOX_PORT_RANGE[1]}` });

			const name = input.name || "ssh-sandbox";
			const app = await createApplication({
				name,
				appName: slugify(name) || "sandbox",
				description: `${RW_MARK.sandbox} SSH sandbox (key auth only)`,
				environmentId: input.environmentId,
				sourceType: "docker",
			});
			await addNewService(ctx, app.applicationId);
			await updateApplication(app.applicationId, {
				sourceType: "docker",
				dockerImage: SANDBOX_IMAGE,
				command: "/bin/sh -c",
				args: [SANDBOX_START],
				env: `SSH_USER=${input.user}\nSSH_AUTHORIZED_KEYS="${keys.join("\\n")}"`,
				applicationStatus: "idle",
			});
			await createMount({ type: "volume", volumeName: `${app.appName}-data`, mountPath: "/data", serviceType: "application", serviceId: app.applicationId });
			await createPort({ applicationId: app.applicationId, publishedPort, targetPort: 22, protocol: "tcp", publishMode: "ingress" });
			await audit(ctx, { action: "create", resourceType: "service", resourceId: app.applicationId, resourceName: app.appName });
			if (input.deploy) await queueDeploy({ applicationId: app.applicationId, applicationType: "application" }, "Create SSH sandbox");
			return { applicationId: app.applicationId, user: input.user, port: publishedPort, host: await sshHost(null), privateKey };
		}),

	sandboxInfo: protectedProcedure.input(z.object({ applicationId: z.string().min(1) })).query(async ({ input, ctx }) => {
		await checkServicePermissionAndAccess(ctx, input.applicationId, { service: ["read"] });
		const app = await findApplicationById(input.applicationId);
		if (rwKindOf(app) !== "sandbox") throw new TRPCError({ code: "BAD_REQUEST", message: "This service is not an SSH sandbox" });
		const env = parseEnv(app.env);
		const port = app.ports.find((p) => p.targetPort === 22);
		const keys = (env.SSH_AUTHORIZED_KEYS ?? "")
			.split(/\\n|\n/)
			.map((k) => k.trim())
			.filter(Boolean)
			.map((k) => {
				const [type, , ...comment] = k.split(/\s+/);
				return { type: type ?? "", comment: comment.join(" "), fingerprint: fingerprint(k) };
			});
		return { user: env.SSH_USER ?? "sandbox", port: port?.publishedPort ?? null, host: await sshHost(app.serverId), keys };
	}),
};
