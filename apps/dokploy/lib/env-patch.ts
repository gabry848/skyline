/* Port of dotenv@16 parse (what the engine uses server side), keeping match offsets so edits
   patch the original text in place instead of rewriting comments and formatting the owner wrote.
   Shared by the Variables tab and the server-side env patch used to replay staged changes. */
const LINE =
	/(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

export type EnvEntry = { key: string; value: string; start: number; end: number };

export function parseEnv(src: string): EnvEntry[] {
	const text = src.replace(/\r\n?/g, "\n");
	const re = new RegExp(LINE.source, "gm");
	const out: EnvEntry[] = [];
	let m: RegExpExecArray | null = re.exec(text);
	while (m) {
		let v = (m[2] ?? "").trim();
		const quote = v[0];
		v = v.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
		if (quote === '"') v = v.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
		const lead = m[0].length - m[0].trimStart().length;
		out.push({ key: m[1]!, value: v, start: m.index + lead, end: m.index + m[0].trimEnd().length });
		m = re.exec(text);
	}
	return out;
}

export const toMap = (entries: EnvEntry[]) => new Map(entries.map((e) => [e.key, e.value]));

export function fmtValue(v: string) {
	if (!/[\s#"'`\\]/.test(v)) return v;
	if (!v.includes('"') && !v.includes("\\")) return `"${v}"`;
	if (!v.includes("'")) return `'${v}'`;
	return `\`${v}\``;
}

export type EnvOp = { key: string; value?: string; del?: boolean };

export function patchEnv(src: string, op: EnvOp) {
	const text = src.replace(/\r\n?/g, "\n");
	const hits = parseEnv(text).filter((e) => e.key === op.key);
	if (op.del) {
		let out = text;
		for (const e of [...hits].reverse()) {
			let a = e.start;
			let b = e.end;
			if (out[b] === "\n") b++;
			else if (a > 0 && out[a - 1] === "\n") a--;
			out = out.slice(0, a) + out.slice(b);
		}
		return out;
	}
	const line = `${op.key}=${fmtValue(op.value ?? "")}`;
	const last = hits.at(-1);
	if (last) return text.slice(0, last.start) + line + text.slice(last.end);
	const base = text.replace(/\s+$/, "");
	return base ? `${base}\n${line}` : line;
}

