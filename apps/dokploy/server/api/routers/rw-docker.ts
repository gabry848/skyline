import { ExecError, execAsync, getSwarmVolumes, listContainerFiles } from "@skyline/server";
import { getDockerCleanupState, setDockerCleanup } from "@skyline/server/skyline/docker-cleanup";
import { quote } from "shell-quote";
import { z } from "zod";
import { adminProcedure, withPermission } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import { containerIdRegex } from "./docker";

/* Docker host page (Workspace › Docker). Skyline runs on one machine, so these read the local Docker only. */

type PsRow = { ID: string; Names: string; Image: string; State: string; Status: string; Ports: string; Labels: string; Mounts: string; RunningFor: string };

const label = (labels: string, key: string) =>
	labels
		.split(",")
		.find((l) => l.startsWith(`${key}=`))
		?.slice(key.length + 1) || null;

const path = z
	.string()
	.min(1)
	.max(4096)
	.refine((p) => p.startsWith("/") && !p.includes("\0"), "Path must be absolute.");

// One line per entry: kind, size, mtime, name. stat is missing in some images, so size and time may be "-".
const LIST_SCRIPT = `cd -- "$1" || exit 1
for f in * .[!.]* ..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  if [ -d "$f" ]; then k=d; else k=f; fi
  s=$(stat -c %s -- "$f" 2>/dev/null || echo -)
  m=$(stat -c %Y -- "$f" 2>/dev/null || echo -)
  printf '%s\\t%s\\t%s\\t%s\\n' "$k" "$s" "$m" "$f"
done`;

export type ContainerEntry = { name: string; isDirectory: boolean; size: number | null; modified: number | null };

export const rwDockerProcedures = {
	/** The automatic cleanup of this machine: on/off, schedule, scope, next and last run. */
	dockerCleanup: adminProcedure.query(() => getDockerCleanupState()),

	setDockerCleanup: adminProcedure
		.input(
			z.object({
				enabled: z.boolean(),
				time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM."),
				days: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day."),
				containers: z.boolean(),
				images: z.boolean(),
				builder: z.boolean(),
				volumes: z.boolean(),
				olderThanHours: z.number().int().min(1).max(720),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const state = await setDockerCleanup(input);
			await audit(ctx, { action: "update", resourceType: "settings", resourceName: "docker-cleanup", metadata: input });
			return state;
		}),

	/** Every container with the labels that tie it to a Skyline service and the volumes it mounts. */
	dockerContainers: withPermission("docker", "read").query(async () => {
		const { stdout } = await execAsync("docker ps -a --no-trunc --format '{{json .}}'");
		return stdout
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as PsRow)
			.map((r) => ({
				containerId: r.ID.slice(0, 12),
				name: r.Names,
				image: r.Image,
				state: r.State,
				status: r.Status,
				ports: r.Ports,
				swarmService: label(r.Labels, "com.docker.swarm.service.name"),
				composeProject: label(r.Labels, "com.docker.compose.project"),
				composeService: label(r.Labels, "com.docker.compose.service"),
				mounts: r.Mounts ? r.Mounts.split(",").filter(Boolean) : [],
			}));
	}),

	/** Volumes the cleanup keeps even without a container, as those of stopped services. */
	serviceVolumes: withPermission("docker", "read").query(() => getSwarmVolumes()),

	/** A folder of a container with sizes and modification times, falling back to names only. */
	containerFolder: withPermission("docker", "read")
		.input(z.object({ containerId: z.string().min(1).regex(containerIdRegex, "Invalid container id."), path }))
		.query(async ({ input }): Promise<ContainerEntry[]> => {
			try {
				const { stdout } = await execAsync(`docker exec ${quote([input.containerId])} sh -c ${quote([LIST_SCRIPT])} sh ${quote([input.path])}`);
				return stdout
					.split("\n")
					.filter(Boolean)
					.map((line) => {
						const [k, s, m, ...rest] = line.split("\t");
						return {
							name: rest.join("\t"),
							isDirectory: k === "d",
							size: k === "d" || s === "-" ? null : Number(s),
							modified: m === "-" ? null : Number(m) * 1000,
						};
					})
					.sort((a, b) => (a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name)));
			} catch (e) {
				// No sh in the image (distroless): the engine's own listing gives the right error.
				if (e instanceof ExecError && (e.exitCode === 126 || e.exitCode === 127)) {
					const rows = await listContainerFiles(input.containerId, input.path);
					return rows.map((r) => ({ ...r, size: null, modified: null }));
				}
				throw e;
			}
		}),
};
