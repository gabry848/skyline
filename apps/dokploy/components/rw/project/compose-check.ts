export type ComposeCheck = { ok: true; services: string[] } | { ok: false; error: string } | null;

export async function checkCompose(text: string): Promise<ComposeCheck> {
	if (!text.trim()) return null;
	// loaded on demand so the YAML parser stays out of the project page bundle
	const { parse } = await import("yaml");
	try {
		const doc = parse(text) as { services?: unknown } | null;
		const services = doc?.services;
		const names = services && typeof services === "object" && !Array.isArray(services) ? Object.keys(services) : [];
		return names.length ? { ok: true, services: names } : { ok: false, error: "No services: a compose file needs a services section." };
	} catch (e) {
		// the parser ends its first line with ":" before quoting the source, which is dropped here
		const line = (e instanceof Error ? e.message : String(e)).split("\n")[0]?.replace(/:\s*$/, "");
		return { ok: false, error: line || "Invalid YAML" };
	}
}
