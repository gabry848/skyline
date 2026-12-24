import { inArray } from "drizzle-orm";
import { db } from "../../db";
import { domains } from "../../db/schema";
import { getDokployUrl } from "../../services/admin";
import { type Domain, getServerIpCandidates, validateDomain } from "../../services/domain";
import { every, runInOneProcess } from "../background";
import { getEntitySettings, listEntitySettings, setEntitySetting } from "../entity-settings";
import { sendUsageAlert } from "../volume-alerts";
import { type AcmeError, readAcmeErrors, requestMissingCertificates } from "./acme";
import { asciiHost, readServedCertificate, type ServedCertificate, traefikAddress } from "./served";
import type { CertificateStatus, DomainCertificate } from "./status";

const LOCK_KEY = 7469103;
const CHECK_EVERY_MS = 10_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * How long to wait before each request after the one Traefik makes by itself. Let's Encrypt refuses a
 * name after 5 failed checks in an hour or 5 equal certificates in a week, so there are only three.
 */
const RETRY_AFTER = [MINUTE, 3 * MINUTE, 10 * MINUTE];
const MAX_RETRIES = RETRY_AFTER.length;
const LAST_WAIT = 2 * MINUTE;

/** A host whose certificate Traefik was asked for, until it is served or given up. Times are in epoch ms. */
export type CertificateWatch = {
	host: string;
	serverId: string | null;
	startedAt: number;
	retries: number;
	nextAt: number;
	reason: string | null;
	failed: boolean;
};

const KEY = "certificate";
const REQUESTS_KEY = "certificateRequests";
const serverKey = (serverId: string | null) => serverId ?? "local";
const watchKey = (serverId: string | null, host: string) => `${serverKey(serverId)}:${host}`;

const save = (w: CertificateWatch) => setEntitySetting("host", watchKey(w.serverId, w.host), KEY, w);
const drop = (w: CertificateWatch) => setEntitySetting("host", watchKey(w.serverId, w.host), KEY, null);

/** A time Skyline made Traefik ask again on a server, with the hosts that had no certificate then. */
type CertificateRequest = { at: number; hosts: string[] };

const readRequests = async (serverId: string | null, now: number) => {
	const id = serverKey(serverId);
	const all = (await getEntitySettings<CertificateRequest[]>("server", [id], REQUESTS_KEY))[id] ?? [];
	return all.filter((r) => r.at > now - HOUR);
};

const request = async (serverId: string | null, hosts: string[], recent: CertificateRequest[], now: number) => {
	await requestMissingCertificates(serverId);
	await setEntitySetting("server", serverKey(serverId), REQUESTS_KEY, [...recent, { at: now, hosts }]);
};

/** When every one of these hosts can be asked for once more, at `limit` times an hour each. */
const nextSlot = (hosts: string[], recent: CertificateRequest[], limit: number) =>
	Math.max(...hosts.map((host) => (recent.filter((r) => r.hosts.includes(host)).at(-limit)?.at ?? -HOUR) + HOUR));

export const usesLetsEncrypt = (d: Pick<Domain, "https" | "enabled" | "certificateType">) => d.https && d.enabled && d.certificateType === "letsencrypt";

/**
 * Follows the certificates of domains Traefik has just been given, since that is when it asks for them.
 * A host already followed keeps its count of retries.
 */
export const watchCertificates = async (list: Domain[], serverId: string | null) => {
	const hosts = [...new Set(list.filter(usesLetsEncrypt).map((d) => d.host))];
	if (!hosts.length) return;
	try {
		const now = Date.now();
		const current = await getEntitySettings<CertificateWatch>("host", hosts.map((h) => watchKey(serverId, h)), KEY);
		for (const host of hosts) {
			const watch = current[watchKey(serverId, host)];
			if (!watch || watch.failed) await save({ host, serverId, startedAt: now, retries: 0, nextAt: now + RETRY_AFTER[0]!, reason: null, failed: false });
		}
	} catch (error) {
		// The domain itself works: only the check on its certificate is lost.
		console.error("[skyline-certificates] cannot follow the certificates of", hosts.join(", "), error);
	}
};

/**
 * What to do with the hosts of one server that still have no certificate, when the next request can be
 * made at `slot`. It makes Traefik ask for all of them, so it counts as a retry for each.
 */
const planRetries = (missing: CertificateWatch[], errors: Map<string, AcmeError>, slot: number, now: number) => {
	const errorOf = (w: CertificateWatch) => errors.get(asciiHost(w.host));
	const due = missing.filter((w) => w.nextAt <= now);
	const givenUp = due.filter((w) => w.retries >= MAX_RETRIES || errorOf(w)?.final);
	const again = slot <= now && due.length > givenUp.length;
	const watches = missing.flatMap((w): CertificateWatch[] => {
		const next = { ...w, reason: errorOf(w)?.reason ?? w.reason };
		if (givenUp.includes(w)) return [{ ...next, failed: true }];
		if (again) {
			const retries = Math.min(w.retries + 1, MAX_RETRIES);
			return [{ ...next, retries, nextAt: now + (RETRY_AFTER[retries] ?? LAST_WAIT) }];
		}
		return due.includes(w) ? [{ ...next, nextAt: slot }] : [];
	});
	return { again, watches };
};

const service = {
	columns: { name: true, serverId: true },
	with: { environment: { columns: { environmentId: true, name: true }, with: { project: { columns: { projectId: true, name: true, organizationId: true } } } } },
} as const;

/** Whose certificate it is, to report that it failed. */
type Owner = { organizationId: string; service: string; path: string };

/** The owner of each watched host that still wants a certificate, by watch key. */
const findOwners = async (watches: CertificateWatch[]) => {
	const rows = await db.query.domains.findMany({
		where: inArray(
			domains.host,
			watches.map((w) => w.host),
		),
		with: { application: service, compose: service, previewDeployment: { columns: { applicationId: true }, with: { application: service } } },
	});
	const owners = new Map<string, Owner>();
	for (const d of rows.filter(usesLetsEncrypt)) {
		const s = d.application ?? d.compose ?? d.previewDeployment?.application;
		if (!s) continue;
		const { project, ...environment } = s.environment;
		const id = d.composeId ? `compose/${d.composeId}` : `application/${d.applicationId ?? d.previewDeployment?.applicationId}`;
		owners.set(watchKey(s.serverId, d.host), {
			organizationId: project.organizationId,
			service: `${s.name} · ${project.name} / ${environment.name}`,
			path: `/project/${project.projectId}/service/${id}/settings?environmentId=${environment.environmentId}`,
		});
	}
	return owners;
};

const explain = async (w: CertificateWatch) => {
	const dns = await validateDomain(w.host, await getServerIpCandidates(w.serverId));
	return dns.isValid ? "Traefik logged no error for this domain" : `The DNS of ${w.host} does not point to this server: ${dns.error}`;
};

const reportFailure = async (w: CertificateWatch, owner: Owner) =>
	sendUsageAlert(
		owner.organizationId,
		{
			title: `No HTTPS certificate for ${w.host}`,
			message: `Visitors get a security warning, and Skyline stopped asking for the certificate. ${w.reason}`,
			fields: [["Service", owner.service]],
			link: `${await getDokployUrl()}${owner.path}`,
		},
		{ alertType: "certificate", host: w.host },
	);

const checkServer = async (serverId: string | null, watches: CertificateWatch[], owners: Map<string, Owner>, now: number) => {
	const address = await traefikAddress(serverId);
	const served = await Promise.all(watches.map((w) => readServedCertificate(w.host, address)));
	const having = (...kinds: ServedCertificate["kind"][]) => watches.filter((_, i) => kinds.includes(served[i]!.kind));
	await Promise.all(having("valid", "untrusted").map(drop));
	const missing = having("missing");
	const open = missing.filter((w) => !w.failed);
	if (!open.some((w) => w.nextAt <= now)) return;

	// A compose stack is followed from the end of its deploy, after Traefik saw its containers.
	const since = Math.min(...open.map((w) => w.startedAt)) - 5 * MINUTE;
	const recent = await readRequests(serverId, now);
	// Traefik asks for the hosts that were given up too.
	const hosts = missing.map((w) => w.host);
	const plan = planRetries(open, await readAcmeErrors(serverId, since), nextSlot(hosts, recent, MAX_RETRIES), now);
	if (plan.again) await request(serverId, hosts, recent, now);
	await Promise.all(
		plan.watches.map(async (w) => {
			if (w.failed) w.reason ??= await explain(w);
			await save(w);
		}),
	);
	for (const w of plan.watches) {
		const owner = owners.get(watchKey(serverId, w.host));
		if (w.failed && owner) await reportFailure(w, owner);
	}
};

/** Drops the watches whose certificate is served, and asks again for the others when it is time. */
export const checkCertificates = async () => {
	const now = Date.now();
	const all = await listEntitySettings<CertificateWatch>("host", KEY);
	if (!all.length) return;
	const owners = await findOwners(all);
	// A watch starts before its new domain is committed, so only a due one can be an orphan.
	const orphans = all.filter((w) => w.nextAt <= now && !owners.has(watchKey(w.serverId, w.host)));
	await Promise.all(orphans.map(drop));
	const watches = all.filter((w) => !orphans.includes(w));
	for (const serverId of new Set(watches.filter((w) => !w.failed).map((w) => w.serverId))) {
		await checkServer(
			serverId,
			watches.filter((w) => w.serverId === serverId),
			owners,
			now,
		).catch((error) => console.error(`[skyline-certificates] check on ${serverKey(serverId)} failed:`, error instanceof Error ? error.message : error));
	}
};

export const startCertificateWatcher = () => runInOneProcess(LOCK_KEY, () => void every(CHECK_EVERY_MS, "[skyline-certificates] check", checkCertificates));

/** One request on the user's word, for a domain that was given up. */
export const retryCertificate = async (host: string, serverId: string | null) => {
	const now = Date.now();
	const recent = await readRequests(serverId, now);
	const slot = nextSlot([host], recent, MAX_RETRIES + 1);
	if (slot > now) throw new Error(`Let's Encrypt refuses a domain after 5 failed checks in an hour. Try again in ${Math.ceil((slot - now) / MINUTE)} minutes`);
	const waiting = (await listEntitySettings<CertificateWatch>("host", KEY)).filter((w) => w.serverId === serverId);
	await request(serverId, [...new Set([host, ...waiting.map((w) => w.host)])], recent, now);
	await save({ host, serverId, startedAt: now, retries: MAX_RETRIES, nextAt: now + LAST_WAIT, reason: null, failed: false });
};

const statusOf = (domain: Domain, served: ServedCertificate, watch?: CertificateWatch): CertificateStatus => {
	if (served.kind === "valid") return { status: "valid", validTo: served.validTo, issuer: served.issuer };
	if (served.kind === "untrusted") return { status: "failed", reason: served.reason };
	if (served.kind === "unreachable") return { status: "unknown", reason: served.reason };
	if (watch?.failed) return { status: "failed", reason: watch.reason! };
	if (watch) return { status: "pending", reason: watch.reason ?? "Waiting for Let's Encrypt", nextAttemptAt: watch.retries < MAX_RETRIES ? new Date(watch.nextAt).toISOString() : null };
	// Traefik reads the domains of a compose stack from its containers.
	if (domain.composeId) return { status: "pending", reason: "Requested when the service is deployed", nextAttemptAt: null };
	return { status: "failed", reason: "Traefik has no certificate for this domain" };
};

/** The certificate each HTTPS domain is served with now, or why it has none. */
export const certificateStatuses = async (list: Domain[], serverId: string | null): Promise<DomainCertificate[]> => {
	const https = list.filter((d) => d.https && d.enabled);
	if (!https.length) return [];
	const address = await traefikAddress(serverId);
	const watches = await getEntitySettings<CertificateWatch>("host", https.map((d) => watchKey(serverId, d.host)), KEY);
	return Promise.all(
		https.map(async (d) => ({
			domainId: d.domainId,
			host: d.host,
			...statusOf(d, await readServedCertificate(d.host, address), watches[watchKey(serverId, d.host)]),
		})),
	);
};
