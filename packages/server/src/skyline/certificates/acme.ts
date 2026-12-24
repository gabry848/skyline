import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { quote } from "shell-quote";
import { stringify } from "yaml";
import { paths } from "../../constants";
import { logText } from "../../setup/traefik-setup";
import { execAsyncRemote, writeFileRemote } from "../../utils/process/execAsync";
import { getRemoteDocker } from "../../utils/servers/remote-docker";

const RETRY = "skyline-certificate-retry";

/**
 * Makes Traefik ask again for every certificate it is missing. It asks only when its configuration
 * changes and never repeats a failed request, so this changes a middleware that no router uses:
 * the sites keep their routes and certificates meanwhile.
 */
export const requestMissingCertificates = async (serverId: string | null) => {
	const file = join(paths(!!serverId).DYNAMIC_TRAEFIK_PATH, `${RETRY}.yml`);
	const config = { http: { middlewares: { [RETRY]: { headers: { customResponseHeaders: { "X-Skyline-Certificate-Retry": new Date().toISOString() } } } } } };
	// Unquoted, the date would be a timestamp for Traefik, which then refuses every file of the folder.
	const yaml = stringify(config, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" });
	const content = `# Skyline changes this file to make Traefik ask again for the certificates it is missing.\n${yaml}`;
	// Moved into place, because Traefik could also read it half-written and ask twice.
	const draft = `${file}.tmp`;
	if (serverId) {
		await writeFileRemote(serverId, draft, content);
		await execAsyncRemote(serverId, `mv ${quote([draft, file])}`);
	} else {
		await writeFile(draft, content);
		await rename(draft, file);
	}
};

export type AcmeError = {
	reason: string;
	/** Asking again soon cannot help. */
	final: boolean;
};

const FINAL = ["rateLimited", "rejectedIdentifier"];

const readEntry = (line: string): { error: string; domains: string[] } | null => {
	try {
		if (line.startsWith("{")) return JSON.parse(line);
		const error = / error=("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
		const domains = / domains=(\[[^\]]*\])/.exec(line)?.[1];
		return error && domains ? { error: JSON.parse(error), domains: JSON.parse(domains) } : null;
	} catch {
		return null;
	}
};

/** The last error for each host in Traefik's log, in its common or JSON format. */
export const parseAcmeErrors = (log: string) => {
	const errors = new Map<string, AcmeError>();
	for (const line of log.split("\n")) {
		if (!line.includes("Unable to obtain ACME certificate")) continue;
		const entry = readEntry(line);
		if (!entry) continue;
		const [, type, detail] = /urn:ietf:params:acme:error:(\w+) :: (.+)/.exec(entry.error) ?? [];
		const reason = detail ? `Let's Encrypt: ${detail.split(/, (?:problem|url): /)[0]!.replace(/\]$/, "")}` : `Traefik: ${entry.error}`;
		for (const host of entry.domains) errors.set(host, { reason: reason.slice(0, 400), final: !!type && FINAL.includes(type) });
	}
	return errors;
};

export const readAcmeErrors = async (serverId: string | null, since: number) => {
	const docker = await getRemoteDocker(serverId);
	const containers = await docker.listContainers({ filters: { name: ["skyline-traefik"] } });
	// Traefik runs as a container, or as a swarm service whose task is called skyline-traefik.1.<id>.
	const traefik = containers.find((c) => c.Names.some((name) => /^\/skyline-traefik(\.|$)/.test(name)));
	if (!traefik) return new Map<string, AcmeError>();
	const logs = await docker.getContainer(traefik.Id).logs({ stdout: true, stderr: true, since: Math.floor(since / 1000), tail: 5000 });
	return parseAcmeErrors(logText(logs));
};
