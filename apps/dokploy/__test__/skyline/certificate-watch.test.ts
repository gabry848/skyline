import type { Domain } from "@skyline/server";
import { db } from "@skyline/server/db";
import { validateDomain } from "@skyline/server/services/domain";
import { type AcmeError, readAcmeErrors, requestMissingCertificates } from "@skyline/server/skyline/certificates/acme";
import type { ServedCertificate } from "@skyline/server/skyline/certificates/served";
import { certificateStatuses, checkCertificates, retryCertificate, watchCertificates } from "@skyline/server/skyline/certificates/watch";
import { sendUsageAlert } from "@skyline/server/skyline/volume-alerts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domainFor, domainRow, settings } from "./certificate-fixtures";

vi.mock("@skyline/server/skyline/entity-settings", async () => (await import("./certificate-fixtures")).entitySettingsInMemory);
vi.mock("@skyline/server/skyline/volume-alerts", () => ({ sendUsageAlert: vi.fn() }));
vi.mock("@skyline/server/skyline/certificates/acme", () => ({ requestMissingCertificates: vi.fn(), readAcmeErrors: vi.fn() }));
vi.mock("@skyline/server/skyline/certificates/served", () => ({
	asciiHost: (host: string) => host,
	traefikAddress: async () => ({ host: "traefik", port: 443 }),
	readServedCertificate: async (host: string) => served.get(host) ?? { kind: "missing" },
}));
vi.mock("@skyline/server/services/domain", () => ({ validateDomain: vi.fn(async () => ({ isValid: true })), getServerIpCandidates: async () => ["203.0.113.1"] }));
vi.mock("@skyline/server/services/admin", () => ({ getDokployUrl: async () => "https://skyline.example.com" }));

const served = vi.hoisted(() => new Map<string, ServedCertificate>());
const valid: ServedCertificate = { kind: "valid", validTo: "2027-03-24T00:00:00.000Z", issuer: "Let's Encrypt" };
const shop = domainFor("shop.example.com");
const blog = domainFor("blog.example.com");
const notFound = { reason: "Let's Encrypt: Certificate not found", final: false };

const start = new Date("2026-12-24T16:00:00Z").getTime();
const minute = (m: number) => start + m * 60_000;
const minutesOf = (calls: number[]) => calls.map((at) => (at - start) / 60_000);

let now: number;
let requests: number[];

const inDatabase = (...domains: ReturnType<typeof domainRow>[]) => vi.mocked(db.query.domains.findMany).mockResolvedValue(domains as never);
const inLog = (errors: Record<string, AcmeError>) => vi.mocked(readAcmeErrors).mockResolvedValue(new Map(Object.entries(errors)));
const statusOf = async (domain: Domain, serverId: string | null = null) => {
	const [{ domainId, host, ...status } = { domainId: "", host: "" }] = await certificateStatuses([domain], serverId);
	return status;
};
/** Lets the clock run, with a check every ten seconds as in the panel. */
const runUntil = async (m: number) => {
	for (; now < minute(m); vi.setSystemTime(now)) {
		now += 10_000;
		vi.setSystemTime(now);
		await checkCertificates();
	}
};

beforeEach(() => {
	settings.clear();
	served.clear();
	now = start;
	requests = [];
	vi.useFakeTimers({ toFake: ["Date"], now });
	vi.mocked(requestMissingCertificates).mockImplementation(async () => void requests.push(Date.now()));
	inDatabase(domainRow(shop), domainRow(blog));
	inLog({});
});
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("a certificate that does not arrive", () => {
	it("is asked again after 1, 3 and 10 more minutes, then given up and reported", async () => {
		inLog({ [shop.host]: notFound });
		await watchCertificates([shop], null);
		expect(await statusOf(shop)).toEqual({ status: "pending", reason: "Waiting for Let's Encrypt", nextAttemptAt: "2026-12-24T16:01:00.000Z" });

		await runUntil(2);
		expect(await statusOf(shop)).toEqual({ status: "pending", reason: notFound.reason, nextAttemptAt: "2026-12-24T16:04:00.000Z" });
		await runUntil(15);
		expect(await statusOf(shop)).toEqual({ status: "pending", reason: notFound.reason, nextAttemptAt: null });
		expect(sendUsageAlert).not.toHaveBeenCalled();

		await runUntil(180);
		expect(minutesOf(requests)).toEqual([1, 4, 14]);
		expect(await statusOf(shop)).toEqual({ status: "failed", reason: notFound.reason });
		expect(vi.mocked(sendUsageAlert).mock.calls).toEqual([
			[
				"org-1",
				{
					title: "No HTTPS certificate for shop.example.com",
					message: "Visitors get a security warning, and Skyline stopped asking for the certificate. Let's Encrypt: Certificate not found",
					fields: [["Service", "web · shop / production"]],
					link: "https://skyline.example.com/project/project-1/service/application/app-1/settings?environmentId=env-1",
				},
				{ alertType: "certificate", host: "shop.example.com" },
			],
		]);
	});

	it("is left alone as soon as it is served", async () => {
		await watchCertificates([shop], null);
		await runUntil(1);
		served.set(shop.host, valid);
		await runUntil(60);
		expect(minutesOf(requests)).toEqual([1]);
		expect(await statusOf(shop)).toEqual({ status: "valid", validTo: "2027-03-24T00:00:00.000Z", issuer: "Let's Encrypt" });
		expect(sendUsageAlert).not.toHaveBeenCalled();
	});

	it("is given up at once when Let's Encrypt will keep refusing it", async () => {
		inLog({ [shop.host]: { reason: "Let's Encrypt: too many certificates", final: true } });
		await watchCertificates([shop], null);
		await runUntil(30);
		expect(requests).toEqual([]);
		expect(await statusOf(shop)).toEqual({ status: "failed", reason: "Let's Encrypt: too many certificates" });
	});

	it("is explained by the DNS when Traefik logged nothing", async () => {
		vi.mocked(validateDomain).mockResolvedValueOnce({ isValid: false, error: "Domain resolves to 198.51.100.7 but should point to 203.0.113.1" });
		await watchCertificates([shop, blog], null);
		await runUntil(30);
		expect(await statusOf(shop)).toEqual({ status: "failed", reason: "The DNS of shop.example.com does not point to this server: Domain resolves to 198.51.100.7 but should point to 203.0.113.1" });
		expect(await statusOf(blog)).toEqual({ status: "failed", reason: "Traefik logged no error for this domain" });
	});

	it("is not asked again while Traefik does not answer", async () => {
		served.set(shop.host, { kind: "unreachable", reason: "Traefik does not answer: timed out" });
		await watchCertificates([shop], null);
		await runUntil(30);
		expect(requests).toEqual([]);
		expect(await statusOf(shop)).toEqual({ status: "unknown", reason: "Traefik does not answer: timed out" });
		served.delete(shop.host);
		await runUntil(31);
		expect(requests).toHaveLength(1);
	});
});

describe("the limits of Let's Encrypt", () => {
	it("one request counts for every domain waiting on the server", async () => {
		await watchCertificates([shop, blog], null);
		await runUntil(60);
		expect(minutesOf(requests)).toEqual([1, 4, 14]);
	});

	it("a domain still without a certificate is asked for three times an hour, whichever domain needs it", async () => {
		await watchCertificates([shop], null);
		await runUntil(20);
		await watchCertificates([blog], null);
		await runUntil(22);
		expect(await statusOf(blog)).toMatchObject({ status: "pending", nextAttemptAt: "2026-12-24T17:01:00.000Z" });
		await runUntil(180);
		expect(minutesOf(requests)).toEqual([1, 4, 14, 61, 64, 74]);
	});

	it("the requests for domains that got their certificate do not hold back another", async () => {
		const others = ["a.example.com", "b.example.com", "c.example.com"].map((host) => domainFor(host));
		inDatabase(...others.map((d) => domainRow(d)), domainRow(shop));
		for (const [i, other] of others.entries()) {
			await watchCertificates([other], null);
			await runUntil(i * 2 + 1);
			served.set(other.host, valid);
			await runUntil(i * 2 + 2);
		}
		await watchCertificates([shop], null);
		await runUntil(8);
		expect(minutesOf(requests)).toEqual([1, 3, 5, 7]);
	});

	it("each server has its own", async () => {
		const remote = domainFor("remote.example.com");
		inDatabase(domainRow(shop), domainRow(remote, "server-1"));
		await watchCertificates([shop], null);
		await watchCertificates([remote], "server-1");
		await runUntil(2);
		expect(vi.mocked(requestMissingCertificates).mock.calls).toEqual([[null], ["server-1"]]);
	});

	it("saving a waiting domain again does not start over, saving a failed one does", async () => {
		await watchCertificates([shop], null);
		await runUntil(5);
		await watchCertificates([shop], null);
		await runUntil(90);
		expect(minutesOf(requests)).toEqual([1, 4, 14]);
		await watchCertificates([shop], null);
		await runUntil(92);
		expect(minutesOf(requests)).toEqual([1, 4, 14, 91]);
	});

	it("the user can ask once more, then has to wait", async () => {
		await watchCertificates([shop], null);
		await runUntil(20);
		await retryCertificate(shop.host, null);
		expect(minutesOf(requests)).toEqual([1, 4, 14, 20]);
		expect(await statusOf(shop)).toEqual({ status: "pending", reason: "Waiting for Let's Encrypt", nextAttemptAt: null });
		await runUntil(23);
		expect(await statusOf(shop)).toMatchObject({ status: "failed" });
		await expect(retryCertificate(shop.host, null)).rejects.toThrow("Try again in 38 minutes");
		expect(requests).toHaveLength(4);
	});
});

describe("what is followed", () => {
	it("only domains that use Let's Encrypt", async () => {
		await watchCertificates([domainFor("a.example.com", { https: false }), domainFor("b.example.com", { enabled: false }), domainFor("c.example.com", { certificateType: "none" })], null);
		expect(settings.size).toBe(0);
	});

	it("until the domain is deleted or stops using it", async () => {
		await watchCertificates([shop, blog], null);
		inDatabase(domainRow({ ...blog, certificateType: "none" }));
		await runUntil(30);
		expect(requests).toEqual([]);
		expect(settings.size).toBe(0);
	});
});

describe("certificateStatuses", () => {
	it("tells why a domain Skyline does not follow has no certificate", async () => {
		const stack = domainFor("stack.example.com", { applicationId: null, composeId: "compose-1" });
		const statuses = await certificateStatuses([shop, stack, domainFor("plain.example.com", { https: false }), domainFor("off.example.com", { enabled: false })], null);
		expect(statuses).toEqual([
			{ domainId: "domain-shop.example.com", host: "shop.example.com", status: "failed", reason: "Traefik has no certificate for this domain" },
			{ domainId: "domain-stack.example.com", host: "stack.example.com", status: "pending", reason: "Requested when the service is deployed", nextAttemptAt: null },
		]);
	});

	it("does not call an expired certificate valid", async () => {
		served.set(shop.host, { kind: "untrusted", reason: "The certificate expired on Apr  1 00:00:00 2020 GMT" });
		expect(await statusOf(shop)).toEqual({ status: "failed", reason: "The certificate expired on Apr  1 00:00:00 2020 GMT" });
	});
});
