import { createInterface } from "node:readline/promises";
import { OpsError } from "@skyline/server/skyline/ops";

export type Out = { json: boolean; yes: boolean };

const color = (code: number) => (s: string) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = color(2);
export const bold = color(1);
export const green = color(32);
export const red = color(31);
export const yellow = color(33);

export const print = (out: Out, human: string | (() => void), value?: unknown) => {
	if (out.json) process.stdout.write(`${JSON.stringify(value ?? (typeof human === "string" ? { message: human } : {}))}\n`);
	else if (typeof human === "string") process.stdout.write(`${human}\n`);
	else human();
};

export const ago = (iso: string) => {
	const s = (Date.now() - Date.parse(iso)) / 1000;
	if (!Number.isFinite(s)) return iso;
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.floor(s / 60)} min ago`;
	if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
	return `${Math.floor(s / 86400)} d ago`;
};

/** Progress goes to stderr so `--json` output stays parseable. */
export const info = (s: string) => process.stderr.write(`${s}\n`);

export const table = (rows: string[][]) => {
	if (!rows.length) return;
	const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
	for (const r of rows) process.stdout.write(`${r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ")}\n`);
};

const interactive = () => !!process.stdin.isTTY && !!process.stderr.isTTY;

export const confirm = async (out: Out, question: string) => {
	if (out.yes) return;
	if (!interactive()) throw new OpsError(`${question} Refusing without a terminal; pass -y to confirm`);
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	const answer = (await rl.question(`${question} ${dim("[y/N]")} `)).trim().toLowerCase();
	rl.close();
	if (answer !== "y" && answer !== "yes") throw new OpsError("Cancelled");
};

/** A numbered pick list; with one option it is taken without asking. */
export const choose = async <T>(label: string, items: T[], name: (x: T) => string): Promise<T> => {
	if (!items.length) throw new OpsError(`No ${label} to choose from`);
	if (items.length === 1) return items[0]!;
	if (!interactive()) throw new OpsError(`Pick a ${label}: ${items.map(name).join(", ")}`);
	process.stderr.write(`${bold(`Select a ${label}:`)}\n`);
	for (const [i, x] of items.entries()) process.stderr.write(`  ${dim(`${i + 1})`)} ${name(x)}\n`);
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	for (;;) {
		const answer = (await rl.question(`${label} [1-${items.length}]: `)).trim();
		const n = Number(answer);
		const byName = items.find((x) => name(x).toLowerCase() === answer.toLowerCase());
		const pick = byName ?? (Number.isInteger(n) && n >= 1 && n <= items.length ? items[n - 1] : undefined);
		if (pick) {
			rl.close();
			return pick;
		}
	}
};
