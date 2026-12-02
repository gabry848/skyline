import * as schema from "@skyline/server/db/schema";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
	CHANNEL_TYPES,
	type Channel,
	type ChType,
	defaults,
	fromChannel,
	PROVIDERS,
	problem,
	toPayload,
	type Values,
} from "@/components/rw/pages/account/notification-channels";

const EVENTS = {
	appDeploy: true,
	appBuildError: true,
	databaseBackup: false,
	volumeBackup: false,
	dokployBackup: false,
	dokployRestart: false,
	dockerCleanup: false,
	serverThreshold: false,
};

const cap = (t: ChType) => t.charAt(0).toUpperCase() + t.slice(1);
const schemaFor = (name: string) =>
	(schema as unknown as Record<string, z.ZodType>)[name]!;

function filled(t: ChType): Values {
	const v = defaults(t);
	for (const f of PROVIDERS[t].fields) {
		if (f.kind === "emails") v[f.key] = "ops@example.com, me@example.com";
		else if (f.kind === "headers")
			v[f.key] = [{ k: "Authorization", v: "Bearer x" }];
		else if ((f.kind === "text" || f.kind === "secret") && !v[f.key])
			v[f.key] =
				f.check === "url"
					? "https://example.com/hook"
					: f.check === "email"
						? "skyline@example.com"
						: "value";
	}
	return v;
}

describe("Skyline notification channel payloads", () => {
	it.each(CHANNEL_TYPES)(
		"%s matches the engine's create, update and test inputs",
		(t) => {
			const v = filled(t);
			expect(problem(t, v)).toBeNull();
			const payload = toPayload(t, v);
			const create = { name: "Alerts", ...EVENTS, ...payload };
			expect(
				schemaFor(`apiCreate${cap(t)}`).safeParse(create).error,
			).toBeUndefined();
			expect(
				schemaFor(`apiUpdate${cap(t)}`).safeParse({
					...create,
					notificationId: "n1",
					[`${t}Id`]: "p1",
				}).error,
			).toBeUndefined();
			expect(
				schemaFor(`apiTest${cap(t)}Connection`).safeParse(payload).error,
			).toBeUndefined();
		},
	);

	it.each(CHANNEL_TYPES)("%s round-trips a stored channel", (t) => {
		const payload = toPayload(t, filled(t));
		const stored = { notificationType: t, [t]: payload } as unknown as Channel;
		expect(toPayload(t, fromChannel(stored))).toEqual(payload);
	});

	it("only sends Pushover retry and expire for emergency priority", () => {
		const v = filled("pushover");
		expect(toPayload("pushover", v)).toMatchObject({
			priority: 0,
			retry: null,
			expire: null,
		});
		const emergency = { ...v, priority: "2" };
		expect(toPayload("pushover", emergency)).toMatchObject({
			priority: 2,
			retry: 60,
			expire: 3600,
		});
		expect(problem("pushover", { ...emergency, retry: "10" })).toMatch(/Retry/);
	});

	it("reports missing and malformed fields", () => {
		expect(problem("slack", defaults("slack"))).toBe("Webhook URL is required");
		expect(
			problem("email", {
				...filled("email"),
				toAddresses: "ops@, me@example.com",
			}),
		).toBe("ops@ is not an email address");
		expect(problem("ntfy", { ...filled("ntfy"), priority: "9" })).toMatch(
			/1 to 5/,
		);
	});
});
