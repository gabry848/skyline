import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { OpsError } from "@skyline/server/skyline/ops";
import { zipSync } from "fflate";

const ALWAYS_SKIP = new Set([".git", "node_modules", ".DS_Store", ".skyline"]);
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

const walk = (root: string, dir: string, out: string[]) => {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (ALWAYS_SKIP.has(entry.name)) continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walk(root, full, out);
		else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
	}
};

/**
 * Files to upload: what git would keep (tracked plus untracked, minus ignored) inside a repository,
 * otherwise everything but .git and node_modules. Uncommitted changes are included, as with `railway up`.
 */
export const selectFiles = (root: string): string[] => {
	try {
		const out = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
		const files = out
			.toString("utf8")
			.split("\0")
			.filter(Boolean)
			.filter((f) => !f.split("/").some((part) => ALWAYS_SKIP.has(part)))
			// Deleted but still tracked files are listed by git; skip what is gone.
			.filter((f) => existsSync(join(root, f)) && statSync(join(root, f)).isFile());
		return [...new Set(files)].sort();
	} catch {
		const files: string[] = [];
		walk(root, root, files);
		return files.sort();
	}
};

export const zipDirectory = (root: string) => {
	const files = selectFiles(root);
	if (!files.length) throw new OpsError(`Nothing to upload in ${root}`);
	const entries: Record<string, Uint8Array> = {};
	let total = 0;
	for (const f of files) {
		const data = readFileSync(join(root, f));
		total += data.length;
		if (total > MAX_UPLOAD_BYTES) throw new OpsError(`${root} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB; add a .gitignore or deploy from Git`);
		entries[f] = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	return { files, bytes: total, zip: zipSync(entries, { level: 6 }) };
};
