# Security policy

## Supported versions

Skyline has no releases: only the latest commit on `main` is supported. Update by running
`scripts/install-server.sh` again (see the README).

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
**Security › Report a vulnerability** on this repository.

Include what is affected, how to reproduce it, and the impact you expect. This is a personal
project maintained by one person, so answers and fixes may take longer than in a company-backed
product.

## Scope

Skyline runs with access to the Docker socket of its server, so anything that lets a user reach
another workspace's resources, run commands on the host or read secrets is in scope.

The deployment engine comes from [Dokploy](https://github.com/Dokploy/dokploy). If the issue is
also in Dokploy, please report it to them as well, following
[their security policy](https://github.com/Dokploy/dokploy/security/policy).
