import { auth0Config, mcpResourceUrl, publicUrl } from "@skyline/server/skyline/external-auth";
import type { NextApiRequest, NextApiResponse } from "next";
import packageInfo from "@/package.json";

/**
 * /.well-known/oauth-protected-resource/mcp (RFC 9728) and /.well-known/skyline.json.
 * The first tells MCP clients that Auth0 issues tokens for /mcp; the second gives the CLI
 * everything it needs to log in, so it only has to know the panel's URL.
 */
export default function metadata(req: NextApiRequest, res: NextApiResponse) {
	const cfg = auth0Config();
	res.setHeader("Cache-Control", "public, max-age=300");
	if (req.query.doc === "skyline") {
		res.json({
			name: "Skyline",
			version: packageInfo.version,
			url: publicUrl(),
			mcpUrl: mcpResourceUrl(),
			cli: { install: `${publicUrl()}/install.sh`, script: `${publicUrl()}/cli/skyline.mjs` },
			auth0: cfg ? { domain: cfg.domain, issuer: cfg.issuer, audience: cfg.audience, clients: cfg.clients } : null,
		});
		return;
	}
	if (!cfg) {
		res.status(404).json({ error: "OAuth is not configured on this Skyline; use an API key" });
		return;
	}
	res.json({
		resource: mcpResourceUrl(),
		authorization_servers: [cfg.issuer],
		bearer_methods_supported: ["header"],
		resource_name: "Skyline",
		resource_documentation: publicUrl(),
	});
}
