import { generateOpenApiDocument } from "@dokploy/trpc-openapi";

type Procedures = Record<string, { _def: { meta?: Record<string, unknown> } }>;

/**
 * The OpenAPI adapter refuses to serve any route when one GET procedure has an input it cannot
 * map to query parameters (nested objects, arrays), so a single such procedure took the whole
 * /api REST surface down. Those procedures are left out of REST instead; tRPC still serves them.
 */
export const excludeIncompatibleOpenApiProcedures = (router: { _def: { procedures: unknown } }) => {
	const procedures = router._def.procedures as Procedures;
	const skipped: string[] = [];
	for (let i = 0; i < 500; i++) {
		try {
			generateOpenApiDocument(router as never, { title: "check", version: "0", baseUrl: "http://localhost/api" });
			break;
		} catch (error) {
			const path = /\[(?:query|mutation)\.([\w.]+)\]/.exec(error instanceof Error ? error.message : "")?.[1];
			const procedure = path ? procedures[path] : undefined;
			if (!path || !procedure || skipped.includes(path)) {
				// Never break the app over the REST layer: the routes it cannot build just answer with an error.
				console.error("[openapi] cannot build the REST API:", error instanceof Error ? error.message : error);
				break;
			}
			const meta = procedure._def.meta ?? {};
			procedure._def.meta = { ...meta, openapi: { ...((meta.openapi as object | undefined) ?? {}), enabled: false } };
			skipped.push(path);
		}
	}
	if (skipped.length) console.warn(`[openapi] left out of the REST API (tRPC only): ${skipped.join(", ")}`);
	return skipped;
};
