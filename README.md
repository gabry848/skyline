# Skyline

Skyline is a personal, self-hosted deployment platform with a Railway-style dashboard.
It runs on a single VM and deploys apps, databases, buckets, functions and sandboxes from
GitHub or Docker images.

![skyline up turns a folder into a URL; on the canvas, staged services deploy together; Claude Code deploys through the MCP server](docs/skyline-launch.gif)

Skyline started as a fork of [Dokploy](https://github.com/Dokploy/dokploy) v0.31.4: the
deployment engine (`packages/server`) and the tRPC API come from Dokploy, the web interface
is new. See [License and attribution](#license-and-attribution).

> Status: personal project, single user, not meant for public hosting.

## What it does

- **Project canvas**: services as cards on a pannable, zoomable canvas; click a card to open
  its pane (Deployments, Variables, Metrics, Logs, Settings).
- **Staged changes**: edits are collected and applied together with "Deploy", like Railway.
- **PR Environments** (optional, per project and per service): pull requests are deployed into a
  persistent `development` environment, a copy of production with its own services, databases
  and generated domains, never into production. Development databases start empty or from a
  chosen snapshot, restored each time they are reset.
- **Services**: GitHub repos (built with Railpack by default), Docker images, Docker Compose,
  databases (Postgres, MySQL, MariaDB, MongoDB, Redis, libSQL), volumes, S3 buckets,
  functions and SSH sandboxes.
- **Networking**: generated domains on a wildcard (`<app>.up.<your-domain>`) with HTTPS,
  custom domains, TCP proxy. Each domain shows the state of its certificate; one that does not
  arrive is asked for again, three times at most, then reported.
- **Observability**: per-service and per-environment metrics and logs.
- **Workspace and account**: people, tokens, SSH keys, templates, usage, notifications.

## Repository layout

| Path | What |
|---|---|
| `apps/dokploy` | Next.js app: the web UI and the tRPC API |
| `apps/dokploy/components/rw`, `pages/{dashboard,project,workspace,account}` | Skyline UI |
| `apps/dokploy/server/api/routers` | tRPC routers (`rw*.ts` are Skyline's own) |
| `packages/server` | Deployment engine: Docker Swarm, Traefik, builds, backups |
| `apps/api`, `apps/schedules`, `apps/monitoring` | Side services inherited from Dokploy |

## Develop locally

Requirements: Node.js 24.22 (see `.nvmrc`), pnpm, Docker.

```bash
pnpm install
cp apps/dokploy/.env.example apps/dokploy/.env   # set DATABASE_URL to your local Postgres
pnpm --filter=dokploy exec tsx -r dotenv/config scripts/rw-dev-setup.ts
pnpm --filter=dokploy run migration:run
pnpm dokploy:dev                                  # http://localhost:3000
```

`scripts/rw-dev-setup.ts` prepares Docker Swarm, the network and Traefik without starting
a bundled Postgres, so you can point `DATABASE_URL` at any database.

Checks, the same ones CI runs:

```bash
pnpm typecheck
pnpm test -- --run
```

Format the files you change with `pnpm check` (Biome); the repository as a whole does not pass
`pnpm format-and-lint` yet.

`pnpm --filter=dokploy run test:docker` also runs the tests that clone and build real repositories,
and the one where a real Traefik gets certificates from a fake Let's Encrypt; they need Docker and
network access, so CI skips them.

## Configuration

Environment variables of the dashboard service. For the `SKYLINE_*` ones marked with *, the older
`DOKPLOY_*` name is still read as a fallback.

| Variable | Effect |
|---|---|
| `NEXT_PUBLIC_PRODUCT_NAME` | Product name shown in the UI and page titles (build time) |
| `BETTER_AUTH_URL` | Public URL of the dashboard, e.g. `https://skyline.example.com`. Also the base of the MCP endpoint and of the CLI login |
| `SKYLINE_PUBLIC_URL` | Overrides `BETTER_AUTH_URL` for the MCP endpoint and the CLI only |
| `SKYLINE_SERVICE_NAME` | Swarm service that runs the dashboard (default `dokploy`; the install script uses `skyline`) |
| `SKYLINE_APPS_WILDCARD_DOMAIN`* | Wildcard used by "Generate domain", e.g. `up.example.com` |
| `SKYLINE_FORK_IMAGE`* | Image the dashboard runs, e.g. `skyline:1a2b3c4`; restarting the dashboard from the panel keeps it |
| `SKYLINE_SECONDARY`* | `true` = run next to another instance on the same database: no boot maintenance, no cron jobs |
| `SKYLINE_METRICS` | `off` disables the metrics and log collector |
| `SKYLINE_AUTH0_DOMAIN` | Auth0 tenant for the CLI login and the MCP OAuth flow, e.g. `example.us.auth0.com`. Unset = API tokens only |
| `SKYLINE_AUTH0_CLIENTS` | Auth0 client IDs by name: `cli=<id>,claude-code=<id>,claude=<id>` |
| `SKYLINE_AUTH0_AUDIENCE` | Audience of the Auth0 API (default `<public URL>/mcp`) |
| `POSTGRES_PASSWORD_FILE`, `BETTER_AUTH_SECRET_FILE` | Docker secrets with the database password and the session secret |

## Install on a server

Skyline publishes no images: [`scripts/install-server.sh`](scripts/install-server.sh) builds the
dashboard from source on the server and runs it as a Docker Swarm service, with its own Postgres and
a Traefik container in front of every app.

Requirements:

- a Linux server (Ubuntu or Debian) with root access; Docker is installed if missing;
- ports 80, 443 and 3000 free;
- 2 vCPU and 8 GB of RAM or more: the build is the heaviest step, and runs on the server;
- DNS records pointing to the server: one for the dashboard (`skyline.example.com`) and a wildcard
  for generated app domains (`*.up.example.com`).

```bash
curl -fsSL https://raw.githubusercontent.com/gabry848/skyline/main/scripts/install-server.sh -o install-server.sh
sudo SKYLINE_URL=https://skyline.example.com \
     SKYLINE_APPS_WILDCARD_DOMAIN=up.example.com \
     bash install-server.sh
```

The script initializes Docker Swarm, creates the `dokploy-network` overlay network, the
`skyline_postgres_password` and `skyline_auth_secret` secrets, the `skyline-postgres` service, builds
`skyline:<commit>` from `main` and starts the `skyline` service and the `skyline-traefik` container.
Every variable it accepts is listed at the top of the script; `SKYLINE_REPO` and `SKYLINE_BRANCH`
choose what to build (for a private fork, use an SSH URL with a deploy key).

Then:

1. open `http://<server-ip>:3000` and create the owner account (the first account becomes the owner);
2. in **Workspace › Domains**, set the dashboard domain and enable HTTPS with Let's Encrypt;
3. connect GitHub in **Workspace › Developer** to deploy repositories.

The engine keeps Dokploy's names for the network (`dokploy-network`) and the configuration directory
(`/etc/dokploy`), so existing installs keep working.

### Update

Run the script again. It pulls the branch, rebuilds the image and rolls the `skyline` service to it;
if the new image does not pass its healthcheck within a minute, Swarm rolls back to the previous one.
The panel has no "update" button: it never pulls images from a registry.

## CLI and MCP

The dashboard serves its own CLI, so the CLI version always matches the server:

```bash
curl -fsSL https://skyline.example.com/install.sh | sh    # needs Node.js 20 or newer
skyline login --host https://skyline.example.com
skyline link          # pick a project and environment for this directory
skyline up            # deploy the current directory
skyline logs
skyline --help
```

`skyline login` opens the browser (Auth0, see below) or, with `--browserless`, prints a device code.
Without Auth0, log in with an API token from **Account › Tokens**: `skyline login --token -`. In CI,
set `SKYLINE_TOKEN` and `SKYLINE_HOST` instead of logging in.

The MCP server lets AI agents manage projects, services, variables, domains and deployments:

- **hosted**: `https://skyline.example.com/mcp` (streamable HTTP). It accepts an API token as a
  Bearer token, or an Auth0 access token through the MCP OAuth flow;
- **local**: `skyline mcp` runs a stdio server that forwards to the hosted one with the CLI login.
  `skyline mcp install --agent claude-code|cursor|codex` adds it to the agent's configuration
  (`--oauth` connects the agent to `/mcp` directly).

### Auth0 (optional)

Auth0 is the OAuth server for the CLI login and for MCP clients; Skyline keeps its own users and
accepts a token when its email belongs to one of them.

1. Create an API whose identifier is `<public URL>/mcp` (or set `SKYLINE_AUTH0_AUDIENCE`).
2. Create one Native application per client and set `SKYLINE_AUTH0_CLIENTS` to their IDs:
   - `cli`: allowed callback `http://127.0.0.1:47130/callback`, Device Code grant enabled;
   - `claude-code`: allowed callback `http://localhost:47131/callback`;
   - `claude`: for the claude.ai connector, with its callback URL.
3. Add a post-login Action that puts the user's email in the access token, since Auth0 access tokens
   carry none by default. For example:

   ```js
   exports.onExecutePostLogin = async (event, api) => {
     api.accessToken.setCustomClaim("https://skyline/email", event.user.email);
     api.accessToken.setCustomClaim("https://skyline/email_verified", event.user.email_verified);
   };
   ```

4. Set `SKYLINE_AUTH0_DOMAIN`, `SKYLINE_AUTH0_CLIENTS` and `BETTER_AUTH_URL` on the dashboard
   service (or pass them to the install script) and restart it.

## Fixes from Dokploy

Skyline no longer merges from Dokploy: the codebases have diverged too far. Watch Dokploy's
[releases](https://github.com/Dokploy/dokploy/releases) and
[security advisories](https://github.com/Dokploy/dokploy/security/advisories), and port the fixes
that touch the engine (`packages/server`) by hand, with a test.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

## License and attribution

Skyline is licensed under the [Apache License 2.0](LICENSE).

It is a derivative work of Dokploy, Copyright 2026-present Dokploy Technology, Inc.,
licensed under the Apache License 2.0. See [NOTICE](NOTICE) for the attribution and the list
of changes, and [LICENSE-DOKPLOY.md](LICENSE-DOKPLOY.md) for Dokploy's original license header.

Skyline does not include Dokploy's `/proprietary` code (Dokploy Source Available License):
it was removed, and the audit log was rewritten from scratch.

Skyline is not affiliated with or endorsed by Dokploy Technology, Inc. "Dokploy" is their
trademark.
