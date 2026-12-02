import { publicUrl } from "@skyline/server/skyline/external-auth";
import type { NextApiRequest, NextApiResponse } from "next";

/**
 * Served as /install.sh: `curl -fsSL https://<skyline>/install.sh | sh`. The CLI comes from this
 * panel (the repository is private), so its version always matches the server's API.
 */
const script = (host: string) => `#!/bin/sh
set -eu
HOST="\${SKYLINE_HOST:-${host}}"
DIR="\${SKYLINE_INSTALL_DIR:-$HOME/.skyline/bin}"

if ! command -v node >/dev/null 2>&1; then
	echo "The Skyline CLI needs Node.js 20 or newer: https://nodejs.org" >&2
	exit 1
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
	echo "The Skyline CLI needs Node.js 20 or newer (found $(node -v))" >&2
	exit 1
fi

mkdir -p "$DIR"
curl -fsSL "$HOST/cli/skyline.mjs" -o "$DIR/skyline.mjs.tmp"
mv "$DIR/skyline.mjs.tmp" "$DIR/skyline.mjs"
cat > "$DIR/skyline" <<'EOF'
#!/bin/sh
exec node "$(dirname "$0")/skyline.mjs" "$@"
EOF
chmod +x "$DIR/skyline"

CONFIG_DIR="$HOME/.skyline"
mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/config.json" ]; then
	printf '{"host":"%s"}\\n' "$HOST" > "$CONFIG_DIR/config.json"
	chmod 600 "$CONFIG_DIR/config.json"
fi

echo "Installed $("$DIR/skyline" --version 2>/dev/null || echo skyline) in $DIR"
case ":$PATH:" in
	*":$DIR:"*) ;;
	*)
		echo "Add it to your PATH, for example:"
		echo "  echo 'export PATH=\\"$DIR:\\$PATH\\"' >> ~/.zshrc && exec zsh"
		;;
esac
echo "Then run: skyline login"
`;

export default function install(_req: NextApiRequest, res: NextApiResponse) {
	res.setHeader("Content-Type", "text/x-shellscript; charset=utf-8");
	res.setHeader("Cache-Control", "no-cache");
	res.send(script(publicUrl()));
}
