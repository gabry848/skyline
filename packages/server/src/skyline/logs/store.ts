import { createReadStream, createWriteStream } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import type Docker from "dockerode";
import { paths } from "../../constants";
import { appNameOf } from "../metrics/containers";
import { getRetentionSettings } from "../settings";

// Docker's json-file driver rotates logs by size, not by age, so Skyline keeps its own copy:
// one file per service per UTC day, <LOG_DIR>/<appName>/<YYYY-MM-DD>.log, gzipped after the day.
// Each line: <ISO timestamp>\t<stdout|stderr>\t<container id (12)>\t<message>
export const logDir = () => join(paths().BASE_PATH, "skyline", "logs");
const STATE_FILE = () => join(logDir(), ".state.json");
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const following = new Map<string, Readable>();
let lastSeen: Record<string, string> = {};
const buffers = new Map<string, string[]>();

const day = (iso: string) => iso.slice(0, 10);

const push = (appName: string, iso: string, stream: string, id: string, message: string) => {
	const key = `${appName}/${day(iso)}`;
	let b = buffers.get(key);
	if (!b) {
		b = [];
		buffers.set(key, b);
	}
	b.push(`${iso}\t${stream}\t${id}\t${message.replace(/\n/g, "\\n")}\n`);
};

const flush = async () => {
	const entries = [...buffers.entries()];
	buffers.clear();
	for (const [key, lines] of entries) {
		const [appName, d] = key.split("/") as [string, string];
		const dir = join(logDir(), appName);
		await mkdir(dir, { recursive: true });
		await appendFile(join(dir, `${d}.log`), lines.join(""));
	}
	await writeFile(STATE_FILE(), JSON.stringify(lastSeen)).catch(() => {});
};

const follow = async (docker: Docker, info: Docker.ContainerInfo) => {
	const appName = appNameOf(info.Labels) ?? info.Names[0]?.replace(/^\//, "") ?? "";
	if (!SAFE.test(appName) || following.has(info.Id)) return;
	const container = docker.getContainer(info.Id);
	const inspect = await container.inspect();
	const since = lastSeen[info.Id] ?? inspect.State.StartedAt;
	const raw = (await container.logs({
		follow: true,
		stdout: true,
		stderr: true,
		timestamps: true,
		since: Math.floor(new Date(since).getTime() / 1000),
	})) as unknown as Readable;
	following.set(info.Id, raw);
	const short = info.Id.slice(0, 12);

	const attach = (s: Readable, name: "stdout" | "stderr") => {
		createInterface({ input: s }).on("line", (line) => {
			const sp = line.indexOf(" ");
			const iso = line.slice(0, sp);
			if (sp < 20 || Number.isNaN(Date.parse(iso))) return;
			// `since` has one-second resolution: drop lines we already stored.
			if (lastSeen[info.Id] && iso <= lastSeen[info.Id]!) return;
			lastSeen[info.Id] = iso;
			push(appName, iso, name, short, line.slice(sp + 1));
		});
	};
	if (inspect.Config.Tty) {
		attach(raw, "stdout");
	} else {
		const out = new PassThrough();
		const err = new PassThrough();
		container.modem.demuxStream(raw, out, err);
		raw.on("end", () => {
			out.end();
			err.end();
		});
		attach(out, "stdout");
		attach(err, "stderr");
	}
	const done = () => following.delete(info.Id);
	raw.on("end", done);
	raw.on("error", done);
};

/** Follows every running container; called periodically to pick up new ones. */
export const syncLogFollowers = async (docker: Docker) => {
	const running = await docker.listContainers();
	const ids = new Set(running.map((c) => c.Id));
	for (const [id, s] of following) {
		if (!ids.has(id)) {
			s.destroy();
			following.delete(id);
		}
	}
	for (const c of running) {
		await follow(docker, c).catch(() => {});
	}
	for (const id of Object.keys(lastSeen)) if (!ids.has(id) && !following.has(id)) delete lastSeen[id];
};

/** Gzips finished days and deletes days older than the log retention. */
export const maintainLogStore = async () => {
	const { logsDays } = await getRetentionSettings();
	const today = new Date().toISOString().slice(0, 10);
	const oldest = new Date(Date.now() - logsDays * 86_400_000).toISOString().slice(0, 10);
	for (const appName of await readdir(logDir()).catch(() => [] as string[])) {
		if (!SAFE.test(appName)) continue;
		const dir = join(logDir(), appName);
		for (const f of await readdir(dir).catch(() => [] as string[])) {
			const d = f.slice(0, 10);
			const p = join(dir, f);
			if (d < oldest) {
				await rm(p, { force: true });
			} else if (f.endsWith(".log") && d < today) {
				await pipeline(createReadStream(p), createGzip(), createWriteStream(`${p}.gz`));
				await rm(p, { force: true });
			}
		}
		if (!(await readdir(dir)).length) await rm(dir, { recursive: true, force: true });
	}
};

let started = false;

export const startLogCollector = async (docker: Docker) => {
	if (started) return;
	started = true;
	await mkdir(logDir(), { recursive: true });
	lastSeen = JSON.parse(await readFile(STATE_FILE(), "utf8").catch(() => "{}"));
	const guard = (label: string, fn: () => Promise<unknown>) => () =>
		fn().catch((e) => console.error(`[skyline-logs] ${label} failed:`, e instanceof Error ? e.message : e));
	await guard("sync", () => syncLogFollowers(docker))();
	setInterval(guard("flush", flush), 2_000);
	setInterval(guard("sync", () => syncLogFollowers(docker)), 30_000);
	setInterval(guard("maintenance", maintainLogStore), 60 * 60_000);
	void guard("maintenance", maintainLogStore)();
	console.log("[skyline-logs] collector running");
};

export interface StoredLogLine {
	t: string;
	stream: "stdout" | "stderr";
	container: string;
	message: string;
}

/**
 * Reads stored lines of the given services between from and to, newest last, keeping at most
 * `limit` lines (the most recent ones). `contains` filters case-insensitively.
 */
export const readStoredLogs = async (input: {
	appNames: string[];
	from: Date;
	to: Date;
	contains?: string;
	limit: number;
}): Promise<StoredLogLine[]> => {
	const fromIso = input.from.toISOString();
	const toIso = input.to.toISOString();
	const needle = input.contains?.toLowerCase();
	const out: StoredLogLine[] = [];
	const days: string[] = [];
	for (let t = Date.parse(fromIso.slice(0, 10)); t <= input.to.getTime(); t += 86_400_000) {
		days.push(new Date(t).toISOString().slice(0, 10));
	}
	for (const appName of input.appNames.filter((a) => SAFE.test(a))) {
		const lines: StoredLogLine[] = [];
		for (const d of days) {
			const base = join(logDir(), appName, `${d}.log`);
			let input_: Readable | undefined;
			if (await stat(base).catch(() => null)) input_ = createReadStream(base);
			else if (await stat(`${base}.gz`).catch(() => null)) input_ = createReadStream(`${base}.gz`).pipe(createGunzip());
			if (!input_) continue;
			for await (const line of createInterface({ input: input_ })) {
				const [t, stream, container, ...rest] = line.split("\t");
				if (!t || t < fromIso || t > toIso) continue;
				const message = rest.join("\t").replace(/\\n/g, "\n");
				if (needle && !message.toLowerCase().includes(needle)) continue;
				lines.push({ t, stream: stream === "stderr" ? "stderr" : "stdout", container: container ?? "", message });
				if (lines.length > input.limit * 2) lines.splice(0, lines.length - input.limit);
			}
		}
		out.push(...lines.slice(-input.limit));
	}
	out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
	return out.slice(-input.limit);
};

/** Bytes used by the log store, for the retention setting UI. */
export const logStoreSize = async () => {
	let total = 0;
	for (const appName of await readdir(logDir()).catch(() => [] as string[])) {
		const dir = join(logDir(), appName);
		for (const f of await readdir(dir).catch(() => [] as string[])) {
			total += (await stat(join(dir, f)).catch(() => ({ size: 0 }))).size;
		}
	}
	return total;
};
