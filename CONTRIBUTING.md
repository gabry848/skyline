# Contributing

Skyline is a personal project. Issues and small pull requests are welcome; for anything larger,
open an issue first to check that it fits.

## Setup

Follow [Develop locally](README.md#develop-locally) in the README: Node.js 24.22 (see `.nvmrc`),
pnpm and Docker.

## Before opening a pull request

```bash
pnpm typecheck
pnpm test -- --run
pnpm check          # formats the files you changed (Biome)
```

CI runs the first two on every pull request. Tests that need Docker (real builds, certificates from a
real Traefik) are skipped there; run them with `pnpm --filter=dokploy run test:docker` when you change
the builders or the certificate checks.

## Guidelines

- Keep each pull request to one change, with a test when it fixes a bug.
- Write commit messages in English, in the imperative ("Add volume backups to the service pane").
- Comment only the reasons that the code cannot show: workarounds, surprising decisions, limits of
  an external API.
- The engine (`packages/server`) comes from Dokploy. Skyline no longer merges from Dokploy; a fix
  ported from it should link the original commit or advisory.

## License

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE), like the rest of the project.
