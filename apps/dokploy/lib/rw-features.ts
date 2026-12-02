/* Service kinds the Dokploy engine does not have (Bucket, Function, SSH sandbox), built on plain
   compose/application services. The description prefix is how the UI recognises them. */

export type RwKind = "bucket" | "function" | "sandbox";

export const RW_MARK: Record<RwKind, string> = {
	bucket: "rw:bucket",
	function: "rw:function",
	sandbox: "rw:sandbox",
};

export function rwKindOf(s: { description?: string | null }): RwKind | null {
	const m = /^rw:(bucket|function|sandbox)\b/.exec(s.description ?? "");
	return (m?.[1] as RwKind | undefined) ?? null;
}

export const BUCKET_IMAGE = "pgsty/minio:RELEASE.2026-08-04T00-00-00Z";
export const BUCKET_REGION = "us-east-1";
export const BUCKET_SERVICE = "minio";
export const FUNCTION_IMAGE = "oven/bun:1.4.4-alpine";
export const FUNCTION_PORT = 3000;
export const SANDBOX_IMAGE = "alpine:3.24";
export const SANDBOX_PORT_RANGE = [2222, 2299] as const;

/* The official minio/minio images are gone from Docker Hub and Quay; pgsty/minio is a maintained
   build of the same server that still ships `mc`, used here to create the bucket on first boot. */
export function bucketComposeFile() {
	const start = [
		'minio server /data --address ":9000" --console-address ":9001" &',
		"pid=$$!",
		"trap 'kill $$pid' TERM INT",
		'until mc alias set local http://127.0.0.1:9000 "$$MINIO_ROOT_USER" "$$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do sleep 1; done',
		'mc mb --ignore-existing "local/$$BUCKET_NAME"',
		"wait $$pid",
	].join("\n");
	return `services:
  ${BUCKET_SERVICE}:
    image: ${BUCKET_IMAGE}
    restart: unless-stopped
    entrypoint: ["/bin/sh", "-c"]
    command:
      - |
${start
	.split("\n")
	.map((l) => `        ${l}`)
	.join("\n")}
    environment:
      MINIO_ROOT_USER: \${MINIO_ROOT_USER}
      MINIO_ROOT_PASSWORD: \${MINIO_ROOT_PASSWORD}
      BUCKET_NAME: \${BUCKET_NAME}
    volumes:
      - bucket-data:/data
    labels:
      dokploy.rw.kind: bucket
volumes:
  bucket-data:
`;
}

export function parseEnv(env: string | null | undefined) {
	const out: Record<string, string> = {};
	for (const line of (env ?? "").split("\n")) {
		const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
		if (!m) continue;
		let v = m[2]!.trim();
		if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
		out[m[1]!] = v;
	}
	return out;
}

/* Replace (or append) one KEY=value line, keeping every other line as the user wrote it. */
export function setEnvLine(env: string | null | undefined, key: string, value: string) {
	const lines = (env ?? "").split("\n");
	const re = new RegExp(`^\\s*(?:export\\s+)?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
	const i = lines.findIndex((l) => re.test(l));
	if (i >= 0) lines[i] = `${key}=${value}`;
	else {
		while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
		lines.push(`${key}=${value}`);
	}
	return lines.join("\n");
}

export const FN_CODE_KEY = "APP_CODE_B64";

/* Runs the single-file source kept (base64) in the service env; Bun auto-installs imports such as "hono@4". */
export const FUNCTION_START = `mkdir -p /app && printf %s "$${FN_CODE_KEY}" | base64 -d > /app/index.tsx && cd /app && exec bun run index.tsx`;

export type FnTemplate = "rest" | "jsx" | "cron";

export const FN_TEMPLATES: Record<FnTemplate, { label: string; prompt: string; http: boolean; code: string }> = {
	rest: {
		label: "Rest API",
		prompt: 'Create a REST API that returns "Hello world". Make sure it has a health check endpoint and CORS enabled.',
		http: true,
		code: `// index.tsx (Bun runtime)
import { Hono } from "hono@4";
import { cors } from "hono/cors";

const app = new Hono();

app.use("/*", cors());
app.get("/", (c) => c.text("Hello world!"));
app.get("/api/health", (c) => c.json({ status: "ok" }));

Bun.serve({
  port: import.meta.env.PORT ?? 3000,
  fetch: app.fetch,
});
`,
	},
	jsx: {
		label: "Website with JSX",
		prompt: "Create a website with a landing page rendered with JSX on the server.",
		http: true,
		code: `/** @jsxImportSource hono/jsx */
// index.tsx (Bun runtime)
import { Hono } from "hono@4";

const app = new Hono();

const Layout = ({ title, children }: { title: string; children?: unknown }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title>
      <style>{"body{font-family:system-ui;background:#000;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}a{color:#51a2ff}"}</style>
    </head>
    <body>{children}</body>
  </html>
);

app.get("/", (c) =>
  c.html(
    <Layout title="Hello from Bun">
      <main>
        <h1>Hello world!</h1>
        <p>Rendered with JSX at {new Date().toISOString()}</p>
      </main>
    </Layout>,
  ),
);

Bun.serve({
  port: import.meta.env.PORT ?? 3000,
  fetch: app.fetch,
});
`,
	},
	cron: {
		label: "Run a cron every hour",
		prompt: "Run a job every hour and log when it ran.",
		http: false,
		code: `// index.tsx (Bun runtime): runs job() at the start of every hour
async function job() {
  console.log(\`[cron] job ran at \${new Date().toISOString()}\`);
}

const HOUR = 60 * 60 * 1000;
const untilNextHour = () => HOUR - (Date.now() % HOUR);

async function tick() {
  try {
    await job();
  } catch (err) {
    console.error("[cron] job failed", err);
  }
  setTimeout(tick, untilNextHour());
}

console.log(\`[cron] scheduled, next run in \${Math.round(untilNextHour() / 1000)}s\`);
setTimeout(tick, untilNextHour());
`,
	},
};

export const toB64 = (s: string) =>
	typeof Buffer !== "undefined" ? Buffer.from(s, "utf8").toString("base64") : btoa(String.fromCharCode(...new TextEncoder().encode(s)));

export const fromB64 = (s: string) => {
	if (typeof Buffer !== "undefined") return Buffer.from(s, "base64").toString("utf8");
	const bin = atob(s);
	return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/* Key-only sshd on Alpine. Host keys and the home directory live on the /data volume so a
   redeploy keeps the host fingerprint and the user's files. "*" in shadow = no password but not locked
   (sshd refuses public keys for locked "!" accounts). */
export const SANDBOX_START = [
	"set -e",
	"until apk add --no-cache openssh-server >/dev/null; do sleep 3; done",
	"mkdir -p /data/hostkeys /data/home",
	'[ -f /data/hostkeys/ssh_host_ed25519_key ] || ssh-keygen -q -t ed25519 -N "" -f /data/hostkeys/ssh_host_ed25519_key',
	'id "$SSH_USER" >/dev/null 2>&1 || adduser -D -H -h /data/home -s /bin/sh "$SSH_USER"',
	'sed -i "s/^$SSH_USER:!/$SSH_USER:*/" /etc/shadow',
	"mkdir -p /data/home/.ssh",
	"printf '%s\\n' \"$SSH_AUTHORIZED_KEYS\" > /data/home/.ssh/authorized_keys",
	'chown -R "$SSH_USER:$SSH_USER" /data/home',
	"chmod 700 /data/home/.ssh && chmod 600 /data/home/.ssh/authorized_keys",
	"exec /usr/sbin/sshd -D -e -h /data/hostkeys/ssh_host_ed25519_key -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no -o AuthenticationMethods=publickey",
].join("\n");

// The comment is limited to characters that survive a double-quoted .env value unchanged.
export const SSH_KEY_RE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]+( [^\n"$`\\]*)?$/;

const ADJ = ["adaptable", "desirable", "brave", "calm", "clever", "cosmic", "eager", "gentle", "glowing", "happy", "lively", "lucky", "mellow", "nimble", "proud", "quiet", "rapid", "shiny", "steady", "sunny", "swift", "tidy", "vivid", "witty"];
const NOUN = ["trunk", "sparkle", "harbor", "meadow", "comet", "pebble", "lantern", "orchard", "canyon", "breeze", "falcon", "galaxy", "island", "maple", "nebula", "otter", "pixel", "quartz", "river", "summit", "tundra", "voyage", "willow", "zephyr"];
export const randomName = () =>
	`${ADJ[Math.floor(Math.random() * ADJ.length)]}-${NOUN[Math.floor(Math.random() * NOUN.length)]}`;
