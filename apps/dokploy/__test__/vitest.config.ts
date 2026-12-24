import path from "node:path";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// These clone and build real repositories with Docker and Nixpacks, or run Traefik, so they need network
// access and a Docker daemon: run them with `pnpm --filter=dokploy run test:docker`.
const dockerTests = [
	"__test__/deploy/application.real.test.ts",
	"__test__/skyline/certificates.real.test.ts",
];

export default defineConfig({
	test: {
		include: ["__test__/**/*.test.ts"],
		exclude: [
			"**/node_modules/**",
			"**/dist/**",
			"**/.docker/**",
			...(process.env.SKYLINE_DOCKER_TESTS === "1" ? [] : dockerTests),
		],
		pool: "forks",
		setupFiles: [path.resolve(__dirname, "setup.ts")],
	},
	define: {
		"process.env": {
			NODE: "test",
			GITHUB_CLIENT_ID: "test",
			GITHUB_CLIENT_SECRET: "test",
			GOOGLE_CLIENT_ID: "test",
			GOOGLE_CLIENT_SECRET: "test",
		},
	},
	plugins: [
		tsconfigPaths({
			projects: [path.resolve(__dirname, "../tsconfig.json")],
		}),
	],
	resolve: {
		alias: {
			"@skyline/server": path.resolve(
				__dirname,
				"../../../packages/server/src",
			),
		},
	},
});
