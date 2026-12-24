import { createPrivateKey, X509Certificate } from "node:crypto";
import { findApplicationById, findComposeById, findDomainById } from "@skyline/server";
import { db } from "@skyline/server/db";
import { checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import { certificateStatuses, retryCertificate, usesLetsEncrypt } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { protectedProcedure, withPermission } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import { apiFindDomain, certificates } from "@/server/db/schema";

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

export type CertInfo =
	| { ok: true; names: string[]; issuer: string | null; validFrom: string; validTo: string; chain: number; selfSigned: boolean; key: string | null }
	| { ok: false; error: string };

const field = (dn: string, k: string) => dn.split("\n").find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;

/* Reads the leaf certificate of a PEM bundle; the names come from the SAN list, falling back to the CN. */
export function describeCertificate(pem: string): CertInfo {
	const blocks = pem.match(PEM_BLOCK) ?? [];
	if (!blocks.length) return { ok: false, error: "No certificate found: paste a PEM block that starts with -----BEGIN CERTIFICATE-----." };
	try {
		const c = new X509Certificate(blocks[0]!);
		const sans = (c.subjectAltName ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter((s) => s.startsWith("DNS:"))
			.map((s) => s.slice(4));
		const cn = field(c.subject, "CN");
		const details = c.publicKey.asymmetricKeyDetails;
		const type = c.publicKey.asymmetricKeyType?.toUpperCase() ?? null;
		return {
			ok: true,
			names: sans.length ? sans : cn ? [cn] : [],
			issuer: field(c.issuer, "O") ?? field(c.issuer, "CN"),
			validFrom: new Date(c.validFrom).toISOString(),
			validTo: new Date(c.validTo).toISOString(),
			chain: blocks.length,
			selfSigned: c.issuer === c.subject,
			key: type ? `${type}${details?.modulusLength ? ` ${details.modulusLength}` : details?.namedCurve ? ` ${details.namedCurve}` : ""}` : null,
		};
	} catch (e) {
		return { ok: false, error: `Not a valid certificate: ${e instanceof Error ? e.message : String(e)}` };
	}
}

function checkKey(certPem: string, keyPem: string): { matches: boolean | null; error: string | null } {
	const leaf = certPem.match(PEM_BLOCK)?.[0];
	if (!leaf || !keyPem.trim()) return { matches: null, error: null };
	let key: ReturnType<typeof createPrivateKey>;
	try {
		key = createPrivateKey(keyPem);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		// Traefik cannot read encrypted keys either, so this is an error and not something to prompt for.
		if (/passphrase|encrypted|bad decrypt/i.test(msg)) return { matches: false, error: "Encrypted keys are not supported: remove the passphrase first (openssl pkey -in key.pem -out plain.pem)." };
		return { matches: false, error: `Not a valid private key: ${msg}` };
	}
	try {
		return new X509Certificate(leaf).checkPrivateKey(key)
			? { matches: true, error: null }
			: { matches: false, error: "This private key belongs to a different certificate. Pick the key generated together with this certificate." };
	} catch {
		return { matches: null, error: null };
	}
}

export const rwCertificateProcedures = {
	/** Uploaded certificates with what Skyline reads from them, without the private keys. */
	certificates: withPermission("certificate", "read").query(async ({ ctx }) => {
		const rows = await db.query.certificates.findMany({
			where: eq(certificates.organizationId, ctx.session.activeOrganizationId),
			columns: { certificateId: true, name: true, certificateData: true, serverId: true },
		});
		return rows.map(({ certificateData, ...r }) => ({ ...r, info: describeCertificate(certificateData), pem: certificateData }));
	}),

	/** Checks a certificate and key before upload; a mutation so the key never lands in a URL. */
	inspectCertificate: withPermission("certificate", "create")
		.input(z.object({ certificateData: z.string(), privateKey: z.string().optional() }))
		.mutation(({ input }) => ({
			info: describeCertificate(input.certificateData),
			key: input.privateKey ? checkKey(input.certificateData, input.privateKey) : { matches: null, error: null },
		})),

	/** The certificate each HTTPS domain of the service is served with now, or why it has none. */
	domainCertificates: protectedProcedure
		.input(z.object({ type: z.enum(["application", "compose"]), id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { domain: ["read"] });
			const service = input.type === "application" ? await findApplicationById(input.id) : await findComposeById(input.id);
			return certificateStatuses(service.domains, service.serverId);
		}),

	/** Asks Let's Encrypt once more for a domain Skyline has given up. */
	retryDomainCertificate: protectedProcedure.input(apiFindDomain).mutation(async ({ ctx, input }) => {
		const domain = await findDomainById(input.domainId);
		const serviceId = domain.applicationId ?? domain.composeId;
		if (!serviceId) throw new TRPCError({ code: "BAD_REQUEST", message: "This domain does not belong to a service" });
		await checkServicePermissionAndAccess(ctx, serviceId, { domain: ["create"] });
		if (!usesLetsEncrypt(domain)) throw new TRPCError({ code: "BAD_REQUEST", message: "This domain does not use a Let's Encrypt certificate" });
		const service = domain.applicationId ? await findApplicationById(serviceId) : await findComposeById(serviceId);
		await retryCertificate(domain.host, service.serverId).catch((error) => {
			throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) });
		});
		await audit(ctx, { action: "update", resourceType: "domain", resourceId: domain.domainId, resourceName: domain.host, metadata: { certificate: "retried" } });
	}),
};
