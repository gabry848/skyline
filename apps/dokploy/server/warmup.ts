import http from "node:http";

export const WARMUP_HEADER = "x-skyline-warmup";

/**
 * Routes whose first request loads a large server bundle (most import the whole API router). Next
 * requires it synchronously, which blocks the event loop for seconds on a small VM: requests in
 * flight stall and timers fire late, so the first calls after a deploy failed. Loading them before
 * the container reports healthy keeps that away from real traffic. Every request is read-only.
 */
const ROUTES: [method: "GET" | "POST", path: string][] = [
	["GET", "/api/trpc/settings.health"],
	["GET", "/api/skyline-warmup"],
	["POST", "/api/mcp"],
	["GET", "/api/mcp-metadata"],
	["GET", "/api/auth/ok"],
	["GET", "/"],
	["GET", "/dashboard"],
	["GET", "/new"],
	["GET", "/project/warmup"],
	["GET", "/workspace"],
	["GET", "/account"],
	["GET", "/invitation"],
	["GET", "/accept-invitation/warmup"],
	["GET", "/register"],
	["GET", "/reset-password"],
	["GET", "/send-reset-password"],
	["GET", "/swagger"],
];

const load = (port: number, method: string, path: string, timeout: number) =>
	new Promise<void>((resolve) => {
		const req = http.request(
			{ host: "127.0.0.1", port, method, path, timeout, headers: { [WARMUP_HEADER]: "1", "content-type": "application/json" } },
			(res) => {
				res.on("close", resolve);
				res.resume();
			},
		);
		req.on("timeout", () => req.destroy());
		req.on("error", () => resolve());
		req.end(method === "POST" ? "{}" : undefined);
	});

/**
 * Never rejects and gives up after `totalMs`: the Dockerfile HEALTHCHECK allows 60 s of start period
 * plus 5 failed checks 30 s apart, so a slow route must not keep the panel from becoming healthy.
 */
export const warmUpRoutes = async (port: number, { perRequestMs = 30_000, totalMs = 120_000 } = {}) => {
	const started = Date.now();
	let done = 0;
	const all = (async () => {
		for (const [method, path] of ROUTES) {
			await load(port, method, path, perRequestMs);
			done++;
		}
	})();
	await Promise.race([all, new Promise((resolve) => setTimeout(resolve, totalMs).unref())]);
	console.log(`[warmup] ${done}/${ROUTES.length} routes loaded in ${Date.now() - started} ms`);
	return done;
};
