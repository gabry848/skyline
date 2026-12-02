import { describe, expect, it } from "vitest";
import { databaseOfImage, gitProviderLabel, iconFor } from "@/components/rw/lib";

describe("gitProviderLabel", () => {
	it("names every git source", () => {
		expect(["github", "gitlab", "gitea", "bitbucket", "git"].map(gitProviderLabel)).toEqual(["GitHub", "GitLab", "Gitea", "Bitbucket", "Git"]);
	});
	it("returns nothing for image and compose sources", () => {
		expect([gitProviderLabel("docker"), gitProviderLabel("raw"), gitProviderLabel(undefined)]).toEqual([undefined, undefined, undefined]);
	});
});

describe("databaseOfImage", () => {
	it("maps database images to their icon, ignoring registry, tag and digest", () => {
		expect(databaseOfImage("timescale/timescaledb:2.32.0-pg18")).toBe("postgresql");
		expect(databaseOfImage("postgres:16-alpine")).toBe("postgresql");
		expect(databaseOfImage("ghcr.io/bitnami/postgresql@sha256:abc")).toBe("postgresql");
		expect(databaseOfImage("localhost:5000/mysql")).toBe("mysql");
		expect(databaseOfImage("mariadb:11")).toBe("mariadb");
		expect(databaseOfImage("mongo:7")).toBe("mongodb");
		expect(databaseOfImage("redis/redis-stack-server:latest")).toBe("redis");
		expect(databaseOfImage("ghcr.io/tursodatabase/libsql-server:latest")).toBe("sqlite");
	});
	it("uses the generic database icon for databases without a logo", () => {
		expect(databaseOfImage("clickhouse/clickhouse-server:24")).toBe("database");
		expect(databaseOfImage("valkey/valkey:8")).toBe("database");
		expect(databaseOfImage("mcr.microsoft.com/mssql/server:2022-latest")).toBe("database");
	});
	it("leaves other images alone", () => {
		expect(databaseOfImage("nginx:1.27")).toBeNull();
		expect(databaseOfImage("postgrest/postgrest")).toBeNull();
		expect(databaseOfImage("ghcr.io/acme/redis-exporter:1")).toBeNull();
		expect(databaseOfImage(null)).toBeNull();
	});
});

describe("iconFor", () => {
	const app = (source: Record<string, unknown>, icon?: string | null) =>
		({ type: "application", source, icon }) as unknown as Parameters<typeof iconFor>[0];

	it("prefers an uploaded or template icon", () => {
		expect(iconFor(app({ kind: "github" }, "data:image/png;base64,AA=="))).toEqual({ kind: "img", src: "data:image/png;base64,AA==" });
	});
	it("shows a database image as a database", () => {
		expect(iconFor(app({ kind: "docker", image: "timescale/timescaledb:2.32.0-pg18" }))).toEqual({ kind: "img", src: "/rw/icons/postgresql.svg" });
		expect(iconFor(app({ kind: "docker", image: "influxdb:2" }))).toEqual({ kind: "database" });
		expect(iconFor(app({ kind: "docker", image: "nginx" }))).toEqual({ kind: "img", src: "/rw/icons/docker.svg" });
	});
	it("keeps the database type icon for managed databases", () => {
		expect(iconFor({ type: "postgres", source: { kind: "database" } } as Parameters<typeof iconFor>[0])).toEqual({ kind: "img", src: "/rw/icons/postgresql.svg" });
	});
});
