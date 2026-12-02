import { describe, expect, it, vi } from "vitest";

vi.mock("@skyline/server/db", () => ({ db: {} }));
vi.mock("@skyline/server/skyline/external-auth", () => ({
	auth0Config: () => ({ domain: "t.example", issuer: "https://t.example/", audience: "x", clients: { cli: "id-cli", "claude-code": "id-cc", acme: "id-acme" } }),
}));

import { clientLabel, oauthAppInfo, oauthClientIdForSlug, redact, summarizeResult } from "@skyline/server/skyline/connected-apps";

describe("connected apps", () => {
	it("names Auth0 clients from SKYLINE_AUTH0_CLIENTS", () => {
		expect(oauthAppInfo("id-cc")).toEqual({ slug: "claude-code", name: "Claude Code", logo: "claude" });
		expect(oauthAppInfo("id-cli")).toEqual({ slug: "cli", name: "Skyline CLI", logo: "skyline" });
		expect(oauthAppInfo("id-acme")).toEqual({ slug: "acme", name: "Acme", logo: null });
		expect(oauthAppInfo("abcdef123456")).toEqual({ slug: "abcdef123456", name: "OAuth app abcdef…", logo: null });
		expect(oauthClientIdForSlug("claude-code")).toBe("id-cc");
		expect(oauthClientIdForSlug("raw-id")).toBe("raw-id");
	});

	it("masks secrets, variable values and file bodies in logged arguments", () => {
		expect(
			redact({
				project: "shop",
				password: "hunter2",
				apiKey: "sk_1",
				variables: { DATABASE_URL: "postgres://u:p@h/db", NODE_ENV: "production" },
				env: "A=1\nB=two",
				composeFile: "services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: x",
				nested: { token: "t", port: 80 },
			}),
		).toEqual({
			project: "shop",
			password: "••••••",
			apiKey: "••••••",
			variables: { DATABASE_URL: "••••••", NODE_ENV: "••••••" },
			env: "A=••••••\nB=••••••",
			composeFile: "[59 characters]",
			nested: { token: "••••••", port: 80 },
		});
	});

	it("masks a single variable value and every line of a multi-line one", () => {
		expect(redact({ type: "application", op: { key: "APP_PASSWORD_HASH", value: "643650d4e4bc" } })).toEqual({
			type: "application",
			op: { key: "APP_PASSWORD_HASH", value: "••••••" },
		});
		expect(redact({ values: ["a", "b"] })).toEqual({ values: "••••••" });
		expect(redact({ env: 'A=1\nPEM="-----BEGIN KEY-----\nMIIBOgIBAAJB\n-----END KEY-----"\n\nB=' })).toEqual({
			env: "A=••••••\nPEM=••••••\n••••••\n••••••\n\nB=••••••",
		});
	});

	it("keeps errors and changes but only the size of reads", () => {
		expect(summarizeResult('[{"KEY":"secret"},{"K2":"s"}]', { ok: true, write: false })).toBe("2 items");
		expect(summarizeResult('{"DATABASE_URL":"postgres://x"}', { ok: true, write: false })).toBe("1 field");
		expect(summarizeResult("plain text", { ok: true, write: false })).toBe("10 characters");
		expect(summarizeResult('{"deploymentId":"d1","variables":{"A":"b"}}', { ok: true, write: true })).toBe('{"deploymentId":"d1","variables":{"A":"••••••"}}');
		expect(summarizeResult("No service web", { ok: false, write: true })).toBe("No service web");
	});

	it("labels sessions from the user agent and the MCP client", () => {
		expect(clientLabel("skyline-cli/0.3.1 (darwin; MacBook-Pro)", "claude-code/2.1.3")).toBe("MacBook-Pro · skyline 0.3.1 · via claude-code 2.1.3");
		expect(clientLabel("skyline-cli/0.3.1 (linux; fv-az1; github-actions)", null)).toBe("fv-az1 · github-actions · skyline 0.3.1");
		expect(clientLabel("claude-code/2.1.3 (external, cli)", null)).toBe("claude-code 2.1.3");
		expect(clientLabel(null, null)).toBe("Unknown client");
	});
});
