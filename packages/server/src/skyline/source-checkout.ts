import { existsSync } from "node:fs";
import { join } from "node:path";
import { quote } from "shell-quote";
import { paths } from "../constants";
import { execAsyncRemote } from "../utils/process/execAsync";

/**
 * Whether a deploy has already cloned this service's source. Dokploy's rebuild reuses that checkout
 * without fetching, so a service that was never deployed (or lost its checkout) must clone first.
 */
export const hasSourceCheckout = async (kind: "application" | "compose", appName: string, serverId?: string | null) => {
	const { APPLICATIONS_PATH, COMPOSE_PATH } = paths(!!serverId);
	const dir = join(kind === "application" ? APPLICATIONS_PATH : COMPOSE_PATH, appName, "code");
	if (!serverId) return existsSync(dir);
	const { stdout } = await execAsyncRemote(serverId, `test -d ${quote([dir])} && echo yes || true`);
	return stdout.trim() === "yes";
};
