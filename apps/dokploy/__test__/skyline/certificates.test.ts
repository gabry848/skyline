import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createServer as createTcpServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { parseAcmeErrors, requestMissingCertificates } from "@skyline/server/skyline/certificates/acme";
import { readServedCertificate } from "@skyline/server/skyline/certificates/served";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { createTestCa } from "./test-ca";

// Copied from Traefik 3.7.19, without the colours.
const common = (host: string, error: string) =>
	`2026-12-24T16:50:53Z ERR Unable to obtain ACME certificate for domains error="unable to generate a certificate for the domains [${host}]: ${error}" ACME CA=https://acme-v02.api.letsencrypt.org/directory acmeCA=https://acme-v02.api.letsencrypt.org/directory domains=["${host}"] providerName=letsencrypt.acme routerName=web-router-websecure-1@file rule=Host(\`${host}\`)`;
const notFound = (host: string) =>
	`certificates: one or more domains had a problem: [${host}: acme: error: 404 :: POST :: https://acme-v02.api.letsencrypt.org/acme/cert/06b0 :: urn:ietf:params:acme:error:malformed :: Certificate not found]`;
const noDns = (host: string) =>
	`resolver: one or more domains had a problem: [${host}: invalid challenge: acme: error: 400 :: urn:ietf:params:acme:error:dns :: DNS problem: NXDOMAIN looking up A for ${host} - check that a DNS record exists for this domain]`;

describe("parseAcmeErrors", () => {
	it("tells why each host has no certificate, by its last error", () => {
		const errors = parseAcmeErrors(
			[
				common("shop.example.com", notFound("shop.example.com")),
				"2026-12-24T16:51:00Z ERR Error while building TLSStore error=\"nothing about certificates\"",
				common("blog.example.com", notFound("blog.example.com")),
				common("blog.example.com", noDns("blog.example.com")),
			].join("\n"),
		);
		expect(Object.fromEntries(errors)).toEqual({
			"shop.example.com": { reason: "Let's Encrypt: Certificate not found", final: false },
			"blog.example.com": { reason: "Let's Encrypt: DNS problem: NXDOMAIN looking up A for blog.example.com - check that a DNS record exists for this domain", final: false },
		});
	});

	it("reads the JSON log format, and knows when asking again is useless", () => {
		const detail = "too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s, retry after 2026-12-31 00:00:00 UTC";
		const line = JSON.stringify({
			level: "error",
			error: `unable to generate a certificate for the domains [shop.example.com]: acme: error: 429 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-order :: urn:ietf:params:acme:error:rateLimited :: ${detail}`,
			domains: ["shop.example.com"],
			message: "Unable to obtain ACME certificate for domains",
		});
		expect(parseAcmeErrors(line).get("shop.example.com")).toEqual({ reason: `Let's Encrypt: ${detail}`, final: true });
	});

	it("passes on errors that do not come from Let's Encrypt", () => {
		const error = 'cannot get ACME client get directory at \\"https://acme-v02.api.letsencrypt.org/directory\\": dial tcp: i/o timeout';
		expect(parseAcmeErrors(common("shop.example.com", error)).get("shop.example.com")).toEqual({
			reason: 'Traefik: unable to generate a certificate for the domains [shop.example.com]: cannot get ACME client get directory at "https://acme-v02.api.letsencrypt.org/directory": dial tcp: i/o timeout',
			final: false,
		});
	});
});

describe("requestMissingCertificates", () => {
	it("changes a file that Traefik can read", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "certificate-retry-"));
		const dynamic = join(cwd, ".docker/traefik/dynamic");
		mkdirSync(dynamic, { recursive: true });
		vi.spyOn(process, "cwd").mockReturnValue(cwd);
		await requestMissingCertificates(null);
		vi.mocked(process.cwd).mockRestore();
		expect(readdirSync(dynamic)).toEqual(["skyline-certificate-retry.yml"]);
		// Traefik follows YAML 1.1, where an unquoted date is not a string: one such value and it drops every file.
		const config = parse(readFileSync(join(dynamic, "skyline-certificate-retry.yml"), "utf8"), { schema: "yaml-1.1" });
		rmSync(cwd, { recursive: true });
		expect(config.http.middlewares["skyline-certificate-retry"].headers.customResponseHeaders).toEqual({ "X-Skyline-Certificate-Retry": expect.stringMatching(/^\d{4}-/) });
	});
});

describe("readServedCertificate", () => {
	const systemCas = tls.getCACertificates();
	const servers: Server[] = [];
	const listen = async (server: Server) => {
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		return { host: "127.0.0.1", port: (server.address() as AddressInfo).port };
	};
	let traefik: { host: string; port: number };

	beforeAll(async () => {
		const [ca, unknownCa] = await Promise.all([createTestCa(), createTestCa()]);
		tls.setDefaultCACertificates([...systemCas, ca.pem]);
		const contexts: Record<string, tls.SecureContext> = {
			"good.example.test": tls.createSecureContext(await ca.issue("good.example.test")),
			"xn--caff-8oa.example.test": tls.createSecureContext(await ca.issue("xn--caff-8oa.example.test")),
			"old.example.test": tls.createSecureContext(await ca.issueExpired("old.example.test")),
			"private.example.test": tls.createSecureContext(await unknownCa.issue("private.example.test")),
		};
		traefik = await listen(tls.createServer({ ...(await unknownCa.issue("traefik.default")), SNICallback: (name, done) => done(null, contexts[name]) }));
		await Promise.all([ca.remove(), unknownCa.remove()]);
	});
	afterAll(() => {
		tls.setDefaultCACertificates(systemCas);
		for (const server of servers) server.close();
	});

	it("accepts a certificate browsers trust, and tells until when", async () => {
		const served = await readServedCertificate("good.example.test", traefik);
		expect(served).toEqual({ kind: "valid", issuer: "Test CA", validTo: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) });
		expect(await readServedCertificate("caffè.example.test", traefik)).toMatchObject({ kind: "valid" });
	});

	it("does not take Traefik's own certificate for the domain's", async () => {
		expect(await readServedCertificate("new.example.test", traefik)).toEqual({ kind: "missing" });
	});

	it("tells an expired certificate from an untrusted one", async () => {
		expect(await readServedCertificate("old.example.test", traefik)).toEqual({ kind: "untrusted", reason: "The certificate expired on Apr  1 00:00:00 2020 GMT" });
		expect(await readServedCertificate("private.example.test", traefik)).toEqual({ kind: "untrusted", reason: expect.stringContaining("Browsers do not trust the certificate") });
	});

	it("takes a refused handshake for a missing certificate, as with sniStrict", async () => {
		const internalError = Buffer.from("15030300020250", "hex");
		const strict = await listen(createTcpServer((socket) => socket.once("data", () => socket.end(internalError))));
		expect(await readServedCertificate("new.example.test", strict)).toEqual({ kind: "missing" });
	});

	it("does not blame the certificate when Traefik does not answer", async () => {
		const closed = await listen(createTcpServer());
		await new Promise((resolve) => servers.pop()!.close(resolve));
		expect(await readServedCertificate("good.example.test", closed)).toEqual({ kind: "unreachable", reason: expect.stringContaining("Traefik does not answer") });
	});
});
