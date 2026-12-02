import { describe, expect, it } from "vitest";
import { checkCompose } from "@/components/rw/project/compose-check";

describe("checkCompose", () => {
	it("lists the services of a valid file", async () => {
		expect(await checkCompose("services:\n  web:\n    image: nginx\n  db:\n    image: postgres\n")).toEqual({ ok: true, services: ["web", "db"] });
	});

	it("says nothing about an empty editor", async () => {
		expect(await checkCompose("  \n")).toBeNull();
	});

	it("rejects YAML without services", async () => {
		const r = await checkCompose("version: '3'\nvolumes:\n  data:\n");
		expect(r).toMatchObject({ ok: false });
	});

	it("rejects a services list instead of a map", async () => {
		expect(await checkCompose("services:\n  - web\n")).toMatchObject({ ok: false });
	});

	it("reports a parse error on one line", async () => {
		const r = await checkCompose("services: [\n");
		expect(r?.ok).toBe(false);
		if (r && !r.ok) {
			expect(r.error).not.toContain("\n");
			expect(r.error).not.toMatch(/:\s*$/);
		}
	});
});
