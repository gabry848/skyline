import { useRouter } from "next/router";
import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import { api } from "@/utils/api";
import type { CanvasData, CanvasService, ServiceType } from "../lib";

export type PaneRoute =
	| { kind: "none" }
	| { kind: "service"; type: ServiceType; id: string; tab: string }
	| { kind: "volume"; mountId: string; tab: string };

export type ProjectRoute = {
	section: "architecture" | "observability" | "logs" | "settings";
	settingsSection?: string;
	pane: PaneRoute;
	deploymentId?: string;
	deploymentTab?: string;
	/** A cron schedule whose runs are open in the stacked pane, with the selected run and tab. */
	cronId?: string;
	cronRun?: string;
	cronTab?: string;
};

/* /project/[projectId]/[[...slug]]: one page so the shell, canvas and panes stay mounted while navigating. */
export function parseRoute(slug: string[] | undefined, query: Record<string, unknown>): ProjectRoute {
	const s = slug ?? [];
	const q = (k: string) => (typeof query[k] === "string" ? (query[k] as string) : undefined);
	if (s[0] === "service" && s[1] && s[2])
		return {
			section: "architecture",
			pane: { kind: "service", type: s[1] as ServiceType, id: s[2], tab: s[3] ?? "deployments" },
			deploymentId: q("deployment"),
			deploymentTab: q("dtab"),
			cronId: q("cron"),
			cronRun: q("run"),
			cronTab: q("ctab"),
		};
	if (s[0] === "volume" && s[1]) return { section: "architecture", pane: { kind: "volume", mountId: s[1], tab: s[2] ?? "metrics" } };
	if (s[0] === "observability" || s[0] === "logs") return { section: s[0], pane: { kind: "none" } };
	if (s[0] === "settings") return { section: "settings", settingsSection: s[1] ?? "general", pane: { kind: "none" } };
	return { section: "architecture", pane: { kind: "none" } };
}

type Ctx = {
	projectId: string;
	projectName: string;
	environmentId?: string;
	route: ProjectRoute;
	canvas?: CanvasData;
	services: CanvasService[];
	refetch: () => void;
	/** Build an href inside the project keeping the environment. */
	href: (path?: string, query?: Record<string, string | undefined>) => string;
	/** Shallow navigation inside the project page (no reload, panes animate). */
	go: (path?: string, query?: Record<string, string | undefined>) => void;
	serviceHref: (s: { type: string; id: string }, tab?: string, query?: Record<string, string | undefined>) => string;
	findService: (type?: string, id?: string) => CanvasService | undefined;
};

const ProjectContext = createContext<Ctx | null>(null);
export const useProject = () => {
	const c = useContext(ProjectContext);
	if (!c) throw new Error("useProject outside ProjectProvider");
	return c;
};

export function ProjectProvider({
	projectId,
	projectName,
	environmentId,
	route,
	children,
}: {
	projectId: string;
	projectName: string;
	environmentId?: string;
	route: ProjectRoute;
	children: ReactNode;
}) {
	const router = useRouter();
	const canvasQ = api.rw.canvas.useQuery(
		{ environmentId: environmentId ?? "" },
		{ enabled: !!environmentId, refetchInterval: 5000 },
	);
	const href = useCallback(
		(path = "", query: Record<string, string | undefined> = {}) => {
			const q = new URLSearchParams();
			if (environmentId) q.set("environmentId", environmentId);
			for (const [k, v] of Object.entries(query)) if (v) q.set(k, v);
			const qs = q.toString();
			return `/project/${projectId}${path}${qs ? `?${qs}` : ""}`;
		},
		[projectId, environmentId],
	);
	const go = useCallback(
		(path = "", query: Record<string, string | undefined> = {}) => {
			router.push(href(path, query), undefined, { shallow: true, scroll: false });
		},
		[router, href],
	);
	const serviceHref = useCallback(
		(s: { type: string; id: string }, tab?: string, query?: Record<string, string | undefined>) =>
			href(`/service/${s.type}/${s.id}${tab ? `/${tab}` : ""}`, query),
		[href],
	);
	const services = canvasQ.data?.services ?? [];
	const value = useMemo<Ctx>(
		() => ({
			projectId,
			projectName,
			environmentId,
			route,
			canvas: canvasQ.data,
			services,
			refetch: () => void canvasQ.refetch(),
			href,
			go,
			serviceHref,
			findService: (type, id) => services.find((s) => s.type === type && s.id === id),
		}),
		[projectId, projectName, environmentId, route, canvasQ.data, services, href, go, serviceHref, canvasQ],
	);
	return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}
