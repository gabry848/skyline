import { chmodSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

await build({
	entryPoints: [fileURLToPath(new URL("./src/index.ts", import.meta.url))],
	outfile: fileURLToPath(new URL("./dist/skyline.mjs", import.meta.url)),
	bundle: true,
	platform: "node",
	target: "node20",
	format: "esm",
	minify: false,
	legalComments: "inline",
	banner: { js: "#!/usr/bin/env node\nimport { createRequire as __skylineRequire } from 'node:module'; const require = __skylineRequire(import.meta.url);" },
	alias: { "@skyline/server/skyline/ops": fileURLToPath(new URL("../server/src/skyline/ops/index.ts", import.meta.url)) },
	define: { __SKYLINE_CLI_VERSION__: JSON.stringify(pkg.version) },
	logLevel: "warning",
});

chmodSync(fileURLToPath(new URL("./dist/skyline.mjs", import.meta.url)), 0o755);
