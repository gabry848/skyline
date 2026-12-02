/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */

/** @type {import("next").NextConfig} */
const nextConfig = {
	reactStrictMode: true,
	poweredByHeader: false,
	typescript: {
		ignoreBuildErrors: true,
	},
	transpilePackages: ["@skyline/server"],
	// MCP clients and the CLI expect these paths at the root, not under /api.
	async rewrites() {
		return [
			{ source: "/mcp", destination: "/api/mcp" },
			{ source: "/.well-known/oauth-protected-resource/mcp", destination: "/api/mcp-metadata" },
			{ source: "/.well-known/oauth-protected-resource", destination: "/api/mcp-metadata" },
			{ source: "/.well-known/skyline.json", destination: "/api/mcp-metadata?doc=skyline" },
			{ source: "/install.sh", destination: "/api/cli-install" },
		];
	},
	// The engine still writes old dashboard URLs into build notifications and deployment rows.
	async redirects() {
		return [
			{
				source:
					"/dashboard/project/:projectId/environment/:environmentId/services/:type/:id",
				destination:
					"/project/:projectId/service/:type/:id/deployments?environmentId=:environmentId",
				permanent: false,
			},
			{
				source: "/dashboard/project/:projectId/environment/:environmentId",
				destination: "/project/:projectId?environmentId=:environmentId",
				permanent: false,
			},
			{
				source: "/dashboard/project/:projectId",
				destination: "/project/:projectId",
				permanent: false,
			},
			...Object.entries({
				"git-providers": "/workspace/developer",
				registry: "/workspace/developer",
				notifications: "/account/notifications",
				users: "/workspace/people",
				servers: "/workspace/server",
				destinations: "/workspace/backups",
				profile: "/account",
				"ssh-keys": "/workspace/ssh-keys",
			}).map(([page, destination]) => ({
				source: `/dashboard/settings/${page}`,
				destination,
				permanent: false,
			})),
			{ source: "/dashboard/settings/:rest*", destination: "/workspace", permanent: false },
			{
				source:
					"/dashboard/:page(projects|home|overview|deployments|monitoring|docker|swarm|traefik|requests|schedules|networks|sandboxes)/:rest*",
				destination: "/dashboard",
				permanent: false,
			},
		];
	},
	async headers() {
		return [
			{
				// Apply security headers to all routes
				source: "/:path*",
				headers: [
					{ key: "X-Frame-Options", value: "DENY" },
					{
						key: "Content-Security-Policy",
						value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
					},
					{
						key: "Permissions-Policy",
						value: "camera=(), microphone=(), geolocation=()",
					},
					{ key: "X-Permitted-Cross-Domain-Policies", value: "none" },
					{ key: "Cross-Origin-Opener-Policy", value: "same-origin" },
					{ key: "X-Content-Type-Options", value: "nosniff" },
					{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
				],
			},
			{
				// Template logos are third-party SVGs: never let one run script if opened directly.
				source: "/templates/:path*",
				headers: [
					{
						key: "Content-Security-Policy",
						value:
							"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
					},
				],
			},
		];
	},
};

export default nextConfig;
