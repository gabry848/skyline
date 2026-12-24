import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import type { ApplicationNested, Domain } from "@skyline/server";
import { db } from "@skyline/server/db";
import { createDefaultMiddlewares, getDefaultServerTraefikConfig, TRAEFIK_VERSION } from "@skyline/server/setup/traefik-setup";
import { certificateStatuses, checkCertificates } from "@skyline/server/skyline/certificates/watch";
import { sendUsageAlert } from "@skyline/server/skyline/volume-alerts";
import { execAsync } from "@skyline/server/utils/process/execAsync";
import { manageDomain } from "@skyline/server/utils/traefik/domain";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { domainFor, domainRow, settings } from "./certificate-fixtures";
import { type AcmeOutcome, startFakeAcme } from "./fake-acme";

const traefik = vi.hoisted(() => ({ host: "127.0.0.1", port: 0 }));
vi.mock("@skyline/server/skyline/certificates/served", async (original) => ({
	...(await original<typeof import("@skyline/server/skyline/certificates/served")>()),
	traefikAddress: async () => traefik,
}));
vi.mock("@skyline/server/skyline/entity-settings", async () => (await import("./certificate-fixtures")).entitySettingsInMemory);
vi.mock("@skyline/server/skyline/volume-alerts", () => ({ sendUsageAlert: vi.fn() }));
vi.mock("@skyline/server/services/admin", () => ({ getDokployUrl: async () => "https://skyline.example.com" }));

// Skyline reads the log of the container called skyline-traefik, or of its Swarm task skyline-traefik.<n>.
const CONTAINER = "skyline-traefik.certificate-test";
const ACME_HOST = "host.docker.internal";
const MINUTE = 60_000;

const good = domainFor("good.example.test");
const flaky = domainFor("flaky.example.test");
const broken = domainFor("broken.example.test");
const outcomes: Record<string, AcmeOutcome> = { [good.host]: "issue", [flaky.host]: "certificate-not-found", [broken.host]: "dns-problem" };

const systemCas = tls.getCACertificates();
let acme: Awaited<ReturnType<typeof startFakeAcme>>;
let dir: string;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: string, done: () => unknown) => {
	for (let i = 0; i < 100; i++) {
		if (await done()) return;
		await sleep(200);
	}
	throw new Error(`Timed out waiting until ${what}`);
};
const statusOf = async (domain: Domain) => (await certificateStatuses([domain], null))[0]!;

beforeAll(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "certificates-"));
	const dynamic = path.join(dir, ".docker/traefik/dynamic");
	await mkdir(dynamic, { recursive: true });
	vi.spyOn(process, "cwd").mockReturnValue(dir);
	createDefaultMiddlewares();

	acme = await startFakeAcme(ACME_HOST, outcomes);
	tls.setDefaultCACertificates([...systemCas, acme.ca]);
	await writeFile(path.join(dir, "ca.pem"), acme.ca);
	const config = parse(getDefaultServerTraefikConfig(false));
	delete config.providers.docker;
	Object.assign(config.certificatesResolvers.letsencrypt.acme, { caServer: acme.directory, caCertificates: ["/ca.pem"] });
	await writeFile(path.join(dir, "traefik.yml"), stringify(config));

	await execAsync(
		`docker run -d --name ${CONTAINER} --add-host ${ACME_HOST}:host-gateway -p 127.0.0.1::443 -v '${dir}/traefik.yml:/etc/traefik/traefik.yml:ro' -v '${dir}/ca.pem:/ca.pem:ro' -v '${dynamic}:/etc/dokploy/traefik/dynamic' traefik:v${TRAEFIK_VERSION}`,
	);
	const { stdout } = await execAsync(`docker port ${CONTAINER} 443/tcp`);
	traefik.port = Number(stdout.trim().split(":").at(-1));
}, 120_000);

afterAll(async () => {
	vi.useRealTimers();
	tls.setDefaultCACertificates(systemCas);
	await execAsync(`docker rm -f ${CONTAINER}`);
	await acme?.close();
	await rm(dir, { recursive: true, force: true });
});

it("asks again for a certificate that failed, while the other sites keep theirs", { timeout: 120_000 }, async () => {
	vi.mocked(db.query.domains.findMany).mockResolvedValue([good, flaky, broken].map((d) => domainRow(d)) as never);
	const start = Date.now();
	vi.useFakeTimers({ toFake: ["Date"], now: start });
	for (const domain of [good, flaky, broken]) {
		await manageDomain({ appName: domain.host.split(".")[0], serverId: null, redirects: [], security: [] } as unknown as ApplicationNested, domain);
	}
	await until("the good domain has its certificate", async () => (await statusOf(good)).status === "valid");
	await until("the other requests fail", () => acme.requestsFor(flaky.host) && acme.requestsFor(broken.host));

	const seen = new Set<string>();
	let watching = true;
	const visitors = (async () => {
		for (; watching; await sleep(20)) seen.add((await statusOf(good)).status);
	})();

	// Traefik does not ask again by itself, not even when Let's Encrypt works again.
	await sleep(4_000);
	outcomes[flaky.host] = "issue";
	const asked = { flaky: acme.requestsFor(flaky.host), broken: acme.requestsFor(broken.host) };
	await sleep(4_000);
	vi.setSystemTime(start + 0.9 * MINUTE);
	await checkCertificates();
	expect(acme.requestsFor(flaky.host)).toBe(asked.flaky);
	expect(await statusOf(flaky)).toMatchObject({ status: "pending", reason: "Waiting for Let's Encrypt" });

	vi.setSystemTime(start + 1.1 * MINUTE);
	await checkCertificates();
	await until("the flaky domain has its certificate", async () => (await statusOf(flaky)).status === "valid");
	expect(acme.requestsFor(flaky.host)).toBe(asked.flaky + 1);

	for (const [i, minutes] of [4.2, 14.3].entries()) {
		vi.setSystemTime(start + minutes * MINUTE);
		await checkCertificates();
		await until(`retry ${i + 2} reaches the authority`, () => acme.requestsFor(broken.host) === asked.broken + i + 2);
		await sleep(1_000);
	}
	vi.setSystemTime(start + 60 * MINUTE);
	await checkCertificates();
	const reason = "Let's Encrypt: DNS problem: NXDOMAIN looking up A for broken.example.test - check that a DNS record exists for this domain";
	expect(await statusOf(broken)).toMatchObject({ status: "failed", reason });
	expect(sendUsageAlert).toHaveBeenCalledTimes(1);
	expect(vi.mocked(sendUsageAlert).mock.calls[0]![1].message).toContain(reason);
	expect(acme.requestsFor(broken.host)).toBe(asked.broken + 3);
	expect([...settings.keys()].filter((key) => key.startsWith("host/"))).toEqual(["host/local:broken.example.test/certificate"]);

	watching = false;
	await visitors;
	expect([...seen]).toEqual(["valid"]);
});
