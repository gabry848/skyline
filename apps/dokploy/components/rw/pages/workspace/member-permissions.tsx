import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { Dialog, DialogHead } from "@/components/rw/ui";
import { api } from "@/utils/api";

type Perms = {
	accessedProjects: string[];
	accessedEnvironments: string[];
	accessedServices: string[];
	accessedGitProviders: string[];
	accessedServers: string[];
	canCreateProjects: boolean;
	canDeleteProjects: boolean;
	canCreateEnvironments: boolean;
	canDeleteEnvironments: boolean;
	canCreateServices: boolean;
	canDeleteServices: boolean;
	canAccessToTraefikFiles: boolean;
	canAccessToDocker: boolean;
	canAccessToAPI: boolean;
	canAccessToSSHKeys: boolean;
	canAccessToGitProviders: boolean;
};

const CAPABILITIES: [keyof Perms, string][] = [
	["canCreateProjects", "Create projects"],
	["canDeleteProjects", "Delete projects"],
	["canCreateEnvironments", "Create environments"],
	["canDeleteEnvironments", "Delete environments"],
	["canCreateServices", "Create services"],
	["canDeleteServices", "Delete services"],
	["canAccessToGitProviders", "Manage Git providers"],
	["canAccessToSSHKeys", "Manage SSH keys"],
	["canAccessToAPI", "Use the API and tokens"],
	["canAccessToDocker", "Docker containers, images and volumes"],
	["canAccessToTraefikFiles", "Edit Traefik files"],
];

const SERVICE_KEYS = [
	["applications", "applicationId"],
	["compose", "composeId"],
	["postgres", "postgresId"],
	["mysql", "mysqlId"],
	["mariadb", "mariadbId"],
	["mongo", "mongoId"],
	["redis", "redisId"],
	["libsql", "libsqlId"],
] as const;

const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

/** What a member (not an owner or admin, who can do everything) may see and do in the workspace. */
export function MemberPermissionsDialog({ userId, name, onClose }: { userId: string; name: string; onClose: () => void }) {
	const member = api.user.one.useQuery({ userId }, { retry: false });
	const projects = api.project.allForPermissions.useQuery(undefined, { retry: false });
	const servers = api.server.allForPermissions.useQuery(undefined, { retry: false });
	const gitProviders = api.gitProvider.allForPermissions.useQuery(undefined, { retry: false });
	const assign = api.user.assignPermissions.useMutation();
	const utils = api.useUtils();
	const [p, setP] = useState<Perms | null>(null);
	const [open, setOpen] = useState<Set<string>>(new Set());

	useEffect(() => {
		const d = member.data as Partial<Perms> | undefined;
		if (!d || p) return;
		setP({
			accessedProjects: d.accessedProjects ?? [],
			accessedEnvironments: d.accessedEnvironments ?? [],
			accessedServices: d.accessedServices ?? [],
			accessedGitProviders: d.accessedGitProviders ?? [],
			accessedServers: d.accessedServers ?? [],
			...Object.fromEntries(CAPABILITIES.map(([k]) => [k, !!d[k]])),
		} as Perms);
	}, [member.data, p]);

	const tree = useMemo(
		() =>
			((projects.data ?? []) as unknown as { projectId: string; name: string; environments: Record<string, unknown>[] }[]).map((pr) => ({
				id: pr.projectId,
				name: pr.name,
				envs: pr.environments.map((e) => ({
					id: String(e.environmentId),
					name: String(e.name),
					services: SERVICE_KEYS.flatMap(([key, idKey]) =>
						((e[key] as Record<string, unknown>[] | undefined) ?? []).map((sv) => ({ id: String(sv[idKey]), name: String(sv.name) })),
					),
				})),
			})),
		[projects.data],
	);

	const save = async () => {
		if (!p) return;
		try {
			await assign.mutateAsync({ id: userId, ...p });
			await utils.user.one.invalidate({ userId });
			toast.success(`Permissions of ${name} saved`);
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	const set = <K extends keyof Perms>(k: K, v: Perms[K]) => setP((x) => (x ? { ...x, [k]: v } : x));
	const flip = (key: string) => setOpen((s) => {
		const n = new Set(s);
		n.has(key) ? n.delete(key) : n.add(key);
		return n;
	});

	return (
		<Dialog open onClose={onClose} size="wide">
			<DialogHead title={`Permissions · ${name}`} onClose={onClose} />
			<div className="dialog-body mp-body">
				{!p ? (
					<div className="skeleton" style={{ height: 240 }} />
				) : (
					<>
						<h3 className="mp-h">What they can do</h3>
						<div className="mp-caps">
							{CAPABILITIES.map(([k, label]) => (
								<label key={k} className="mp-check">
									<input type="checkbox" checked={p[k] as boolean} onChange={(e) => set(k, e.target.checked as never)} />
									{label}
								</label>
							))}
						</div>

						<h3 className="mp-h">Projects they can see</h3>
						<div className="mp-tree">
							{tree.map((pr) => {
								const on = p.accessedProjects.includes(pr.id);
								return (
									<div key={pr.id}>
										<div className="mp-node">
											<button type="button" className="mp-x" aria-label={`Expand ${pr.name}`} onClick={() => flip(pr.id)}>
												{open.has(pr.id) ? <ChevronDown className="lucide" /> : <ChevronRight className="lucide" />}
											</button>
											<label className="mp-check"><input type="checkbox" checked={on} onChange={(e) => set("accessedProjects", toggle(p.accessedProjects, pr.id, e.target.checked))} />{pr.name}</label>
										</div>
										{open.has(pr.id) &&
											pr.envs.map((env) => (
												<div key={env.id} className="mp-sub">
													<label className={cx("mp-check", !on && "dim")}><input type="checkbox" disabled={!on} checked={p.accessedEnvironments.includes(env.id)} onChange={(e) => set("accessedEnvironments", toggle(p.accessedEnvironments, env.id, e.target.checked))} />{env.name}</label>
													<div className="mp-services">
														{env.services.map((sv) => (
															<label key={sv.id} className={cx("mp-check", !on && "dim")}><input type="checkbox" disabled={!on} checked={p.accessedServices.includes(sv.id)} onChange={(e) => set("accessedServices", toggle(p.accessedServices, sv.id, e.target.checked))} />{sv.name}</label>
														))}
													</div>
												</div>
											))}
									</div>
								);
							})}
							{!tree.length && <p className="muted">No projects yet.</p>}
						</div>

						{!!servers.data?.length && (
							<>
								<h3 className="mp-h">Servers they can deploy to</h3>
								<div className="mp-caps">
									{servers.data.map((s) => (
										<label key={s.serverId} className="mp-check"><input type="checkbox" checked={p.accessedServers.includes(s.serverId)} onChange={(e) => set("accessedServers", toggle(p.accessedServers, s.serverId, e.target.checked))} />{s.name}</label>
									))}
								</div>
							</>
						)}
						{!!gitProviders.data?.length && (
							<>
								<h3 className="mp-h">Git providers they can use</h3>
								<div className="mp-caps">
									{gitProviders.data.map((g) => (
										<label key={g.gitProviderId} className="mp-check"><input type="checkbox" checked={p.accessedGitProviders.includes(g.gitProviderId)} onChange={(e) => set("accessedGitProviders", toggle(p.accessedGitProviders, g.gitProviderId, e.target.checked))} />{g.name}</label>
									))}
								</div>
							</>
						)}
					</>
				)}
			</div>
			<div className="dialog-foot">
				<span className="muted grow">Owners and admins always have every permission.</span>
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!p || assign.isPending} onClick={() => void save()}>Save permissions</button>
			</div>
		</Dialog>
	);
}
