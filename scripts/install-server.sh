#!/usr/bin/env bash
# Installs Skyline on a Linux server, or updates an existing install.
#
# Skyline publishes no images: this script builds the dashboard from source on the server, then runs it
# as a Docker Swarm service next to its own Postgres and a Traefik container. Run it again to update:
# it pulls the branch, rebuilds the image and rolls the dashboard to it, rolling back if the new image
# does not become healthy.
#
#   curl -fsSL https://raw.githubusercontent.com/gabry848/skyline/main/scripts/install-server.sh -o install-server.sh
#   sudo bash install-server.sh
#
# Optional settings (environment variables):
#   SKYLINE_REPO                   git URL to build from (default https://github.com/gabry848/skyline.git)
#   SKYLINE_BRANCH                 branch to build (default main)
#   SKYLINE_SRC                    where the source is checked out (default /opt/skyline/src)
#   SKYLINE_ADVERTISE_ADDR         address Docker Swarm advertises (default: source address of the default route)
#   SKYLINE_URL                    public URL of the dashboard, e.g. https://skyline.example.com (BETTER_AUTH_URL)
#   SKYLINE_APPS_WILDCARD_DOMAIN   wildcard for generated app domains, e.g. up.example.com
#   SKYLINE_AUTH0_DOMAIN, SKYLINE_AUTH0_CLIENTS, SKYLINE_AUTH0_AUDIENCE
#                                  Auth0 login for the CLI and the MCP endpoint (see README)
set -euo pipefail

REPO="${SKYLINE_REPO:-https://github.com/gabry848/skyline.git}"
BRANCH="${SKYLINE_BRANCH:-main}"
SRC="${SKYLINE_SRC:-/opt/skyline/src}"
SERVICE=skyline
POSTGRES_SERVICE=skyline-postgres
TRAEFIK_CONTAINER=skyline-traefik
# The engine keeps Dokploy's network name and config directory, which existing installs depend on.
NETWORK=dokploy-network
CONFIG_DIR=/etc/dokploy
POSTGRES_IMAGE=postgres:16
TRAEFIK_IMAGE=traefik:v3.7.19

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "run this script as root (sudo bash install-server.sh)"
[ "$(uname -s)" = Linux ] || fail "Skyline runs on Linux"
[ ! -f /.dockerenv ] || fail "run this script on the host, not inside a container"

install_packages() {
	if command -v apt-get >/dev/null 2>&1; then
		apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
	elif command -v dnf >/dev/null 2>&1; then
		dnf install -y -q "$@"
	elif command -v yum >/dev/null 2>&1; then
		yum install -y -q "$@"
	else
		fail "install $* and run the script again"
	fi
}

for tool in curl git openssl; do
	command -v "$tool" >/dev/null 2>&1 || install_packages "$tool"
done

if ! command -v docker >/dev/null 2>&1; then
	log "Installing Docker"
	curl -fsSL https://get.docker.com | sh
fi
docker info >/dev/null 2>&1 || fail "the Docker daemon is not running"

service_exists() { docker service inspect "$1" >/dev/null 2>&1; }
port_in_use() { ss -ltnH "( sport = :$1 )" 2>/dev/null | grep -q .; }

if ! service_exists "$SERVICE"; then
	ports=(3000)
	docker container inspect "$TRAEFIK_CONTAINER" >/dev/null 2>&1 || ports+=(80 443)
	for port in "${ports[@]}"; do
		! port_in_use "$port" || fail "port $port is already in use; Skyline needs 80, 443 and 3000"
	done
fi

if [ "$(docker info --format '{{.Swarm.LocalNodeState}}')" != active ]; then
	addr="${SKYLINE_ADVERTISE_ADDR:-$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')}"
	[ -n "$addr" ] || fail "cannot find the server address; set SKYLINE_ADVERTISE_ADDR"
	log "Initializing Docker Swarm on $addr"
	docker swarm init --advertise-addr "$addr" >/dev/null
fi

docker network inspect "$NETWORK" >/dev/null 2>&1 || {
	log "Creating the $NETWORK network"
	docker network create --driver overlay --attachable "$NETWORK" >/dev/null
}

for secret in skyline_postgres_password skyline_auth_secret; do
	docker secret inspect "$secret" >/dev/null 2>&1 || {
		log "Creating the $secret secret"
		openssl rand -hex 32 | docker secret create "$secret" - >/dev/null
	}
done

if ! service_exists "$POSTGRES_SERVICE"; then
	log "Starting Postgres"
	docker service create --detach --name "$POSTGRES_SERVICE" --replicas 1 \
		--constraint 'node.role==manager' --network "$NETWORK" \
		--secret skyline_postgres_password \
		--env POSTGRES_USER=skyline --env POSTGRES_DB=skyline \
		--env POSTGRES_PASSWORD_FILE=/run/secrets/skyline_postgres_password \
		--mount type=volume,source=skyline-postgres,target=/var/lib/postgresql/data \
		"$POSTGRES_IMAGE" >/dev/null
fi

if [ -d "$SRC/.git" ]; then
	log "Updating the source in $SRC"
	git -C "$SRC" fetch --depth 1 origin "$BRANCH"
	git -C "$SRC" reset --hard FETCH_HEAD
else
	log "Cloning $REPO ($BRANCH) into $SRC"
	mkdir -p "$(dirname "$SRC")"
	git clone --depth 1 --branch "$BRANCH" "$REPO" "$SRC"
fi
REV="$(git -C "$SRC" rev-parse --short HEAD)"
IMAGE="skyline:$REV"

# The image reads .env.production from the repository root; Next.js reads the public build variables
# from apps/dokploy. The example file has no trailing newline, hence the leading \n.
cp "$SRC/apps/dokploy/.env.production.example" "$SRC/.env.production"
cp "$SRC/apps/dokploy/.env.production.example" "$SRC/apps/dokploy/.env.production"
printf '\nNEXT_PUBLIC_PRODUCT_NAME=Skyline\n' >>"$SRC/apps/dokploy/.env.production"

log "Building $IMAGE (this takes several minutes and a few GB of RAM)"
docker build -t "$IMAGE" -t skyline:latest "$SRC"

env_vars=("SKYLINE_FORK_IMAGE=$IMAGE")
[ -z "${SKYLINE_URL:-}" ] || env_vars+=("BETTER_AUTH_URL=$SKYLINE_URL")
for name in SKYLINE_APPS_WILDCARD_DOMAIN SKYLINE_AUTH0_DOMAIN SKYLINE_AUTH0_CLIENTS SKYLINE_AUTH0_AUDIENCE; do
	[ -z "${!name:-}" ] || env_vars+=("$name=${!name}")
done
create_env=()
update_env=()
for var in "${env_vars[@]}"; do
	create_env+=(--env "$var")
	update_env+=(--env-add "$var")
done

# The dashboard publishes port 3000 in host mode, so updates stop the old task first; the rollback
# settings bring it back if the new task fails its healthcheck within a minute.
rollout=(--update-failure-action rollback --update-monitor 60s --rollback-monitor 60s)

if service_exists "$SERVICE"; then
	log "Rolling $SERVICE to $IMAGE"
	docker service update --image "$IMAGE" "${update_env[@]}" "${rollout[@]}" --force "$SERVICE" >/dev/null ||
		fail "$IMAGE did not become healthy and was rolled back (docker service ps $SERVICE)"
else
	log "Creating the $SERVICE service"
	mkdir -p "$CONFIG_DIR"
	docker service create --detach --name "$SERVICE" --replicas 1 \
		--constraint 'node.role==manager' --network "$NETWORK" \
		--publish published=3000,target=3000,mode=host \
		--mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock \
		--mount "type=bind,source=$CONFIG_DIR,target=$CONFIG_DIR" \
		--mount type=volume,source=skyline-docker-config,target=/root/.docker \
		--mount type=bind,source=/proc,target=/host/proc,readonly \
		--secret skyline_postgres_password --secret skyline_auth_secret \
		--env POSTGRES_PASSWORD_FILE=/run/secrets/skyline_postgres_password \
		--env BETTER_AUTH_SECRET_FILE=/run/secrets/skyline_auth_secret \
		--env SKYLINE_SERVICE_NAME="$SERVICE" \
		"${create_env[@]}" "${rollout[@]}" \
		"$IMAGE" >/dev/null
fi

log "Waiting for the dashboard to become healthy"
for _ in $(seq 1 90); do
	curl -fsS -o /dev/null http://127.0.0.1:3000/api/trpc/settings.health && break
	sleep 5
done
curl -fsS -o /dev/null http://127.0.0.1:3000/api/trpc/settings.health ||
	fail "the dashboard did not become healthy; check: docker service logs $SERVICE"

# The dashboard writes the Traefik configuration on its first start; Traefik runs as a plain container
# because it publishes 80 and 443 for every app on the server.
if ! docker container inspect "$TRAEFIK_CONTAINER" >/dev/null 2>&1; then
	[ -f "$CONFIG_DIR/traefik/traefik.yml" ] || fail "$CONFIG_DIR/traefik/traefik.yml is missing; check: docker service logs $SERVICE"
	log "Starting Traefik"
	docker run -d --name "$TRAEFIK_CONTAINER" --restart always --network "$NETWORK" \
		-v "$CONFIG_DIR/traefik/traefik.yml:/etc/traefik/traefik.yml" \
		-v "$CONFIG_DIR/traefik/dynamic:$CONFIG_DIR/traefik/dynamic" \
		-v /var/run/docker.sock:/var/run/docker.sock \
		-p 80:80/tcp -p 443:443/tcp -p 443:443/udp \
		"$TRAEFIK_IMAGE" >/dev/null
fi

docker image prune -f >/dev/null 2>&1 || true

addr="$(docker info --format '{{.Swarm.NodeAddr}}')"
# On cloud VMs the Swarm address is private; the public one is what a browser elsewhere needs.
public_addr="$(curl -4 -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
url="http://${public_addr:-$addr}:3000"
[ -z "$public_addr" ] || [ "$public_addr" = "$addr" ] || url="$url (from the server's own network: http://$addr:3000)"
log "Skyline $REV is running"
if [ -n "${SKYLINE_URL:-}" ]; then
	echo "Dashboard: $SKYLINE_URL, once its domain is set in Workspace > Domains; until then $url"
else
	echo "Dashboard: $url"
fi
echo "Create the owner account there, then set the dashboard domain in Workspace > Domains."
