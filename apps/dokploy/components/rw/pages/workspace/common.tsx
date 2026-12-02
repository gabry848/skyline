import { type ReactNode, useCallback, useMemo } from "react";
import { toast } from "sonner";
import type { CanvasService, RouterOutputs } from "@/components/rw/lib";
import { api } from "@/utils/api";

export type Project = RouterOutputs["project"]["all"][number];
export type Env = Project["environments"][number];

export function useAct() {
	return useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
		try {
			const r = await fn();
			if (ok) toast.success(ok);
			return r;
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
			return undefined;
		}
	}, []);
}

export function WsHead({ title, t32 }: { title: ReactNode; t32?: boolean }) {
	return (
		<div className={t32 ? "rwws-head t32" : "rwws-head"}>
			<h1 className="rwws-title">{title}</h1>
		</div>
	);
}

export const maskEmail = (email?: string | null) => {
	if (!email) return "";
	const [user = "", domain = ""] = email.split("@");
	return `${"•".repeat(Math.max(3, Math.min(user.length, 5)))}@${domain}`;
};

export const roleLabel = (r?: string | null) =>
	r === "owner" ? "Owner" : r === "admin" ? "Admin" : r === "member" ? "Member" : (r ?? "");

export type WsEnv = { project: Project; env: Env; services: CanvasService[] };

/* Every environment of every project with its canvas services (domains, volumes, last deployment). */
export function useWorkspaceEnvs() {
	const projects = api.project.all.useQuery();
	const envs = useMemo(
		() => (projects.data ?? []).flatMap((p) => p.environments.map((e) => ({ project: p, env: e }))),
		[projects.data],
	);
	const canvases = api.useQueries((t) => envs.map(({ env }) => t.rw.canvas({ environmentId: env.environmentId })));
	const loading = projects.isLoading || canvases.some((c) => c.isLoading);
	const list: WsEnv[] = envs.map((e, i) => ({ ...e, services: canvases[i]?.data?.services ?? [] }));
	return { loading, projects: projects.data ?? [], envs: list };
}

export function LoadingRows({ n = 3, h = 48 }: { n?: number; h?: number }) {
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
			{Array.from({ length: n }, (_, i) => (
				<div key={i} className="skeleton" style={{ height: h }} />
			))}
		</div>
	);
}
