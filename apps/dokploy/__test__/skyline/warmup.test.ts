import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WARMUP_HEADER, warmUpRoutes } from "@/server/warmup";

const servers: http.Server[] = [];
afterEach(() => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		s.close();
	}
});

const listen = (handler: http.RequestListener) =>
	new Promise<number>((resolve) => {
		const s = http.createServer(handler);
		servers.push(s);
		s.listen(0, "127.0.0.1", () => resolve((s.address() as AddressInfo).port));
	});

describe("warmUpRoutes", () => {
	it("loads every route once, marked as warm-up, whatever they answer", async () => {
		const seen: string[] = [];
		const port = await listen((req, res) => {
			seen.push(`${req.method} ${req.url} ${req.headers[WARMUP_HEADER]}`);
			if (req.url === "/api/skyline-warmup") return req.socket.destroy();
			res.writeHead(req.url === "/api/mcp" ? 401 : 200).end("x");
		});
		const done = await warmUpRoutes(port);
		expect(done).toBe(seen.length);
		expect(seen).toContain("GET /api/trpc/settings.health 1");
		expect(seen).toContain("POST /api/mcp 1");
		expect(seen).toContain("GET / 1");
	});

	it("moves past a route that never answers and stops at the total budget", async () => {
		const port = await listen((req, res) => {
			if (req.url !== "/") res.end("x");
		});
		const started = Date.now();
		const done = await warmUpRoutes(port, { perRequestMs: 100, totalMs: 5_000 });
		expect(done).toBeGreaterThan(6);
		expect(Date.now() - started).toBeLessThan(2_000);

		const all = await listen(() => {});
		const t = Date.now();
		expect(await warmUpRoutes(all, { perRequestMs: 1_000, totalMs: 300 })).toBe(0);
		expect(Date.now() - t).toBeLessThan(1_000);
	});
});
