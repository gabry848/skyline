import { ChevronDown, ExternalLink, PanelsTopLeft, Rocket, Search } from "lucide-react";
import { useRouter } from "next/router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { pixelHarbor } from "@/components/rw/pixel-harbor";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";

const BASE = "/templates";
type Tpl = { id: string; name: string; description?: string; version?: string; logo?: string; tags?: string[]; links?: { github?: string; website?: string; docs?: string } };

export function TemplatesPage() {
	const templates = api.compose.templates.useQuery({}, { staleTime: 10 * 60_000 });
	const [q, setQ] = useState("");
	const [tag, setTag] = useState<string | null>(null);
	const [deploying, setDeploying] = useState<Tpl | null>(null);
	const [limit, setLimit] = useState(30);

	const list = (templates.data ?? []) as Tpl[];
	const [tags, tagCount] = useMemo(() => {
		const c = new Map<string, number>();
		for (const t of list) for (const g of t.tags ?? []) c.set(g, (c.get(g) ?? 0) + 1);
		return [[...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([g]) => g), c.size] as const;
	}, [list]);
	const filtered = useMemo(() => {
		const s = q.trim().toLowerCase();
		return list.filter(
			(t) =>
				(!tag || t.tags?.includes(tag)) &&
				(!s || t.name.toLowerCase().includes(s) || t.description?.toLowerCase().includes(s) || t.tags?.some((g) => g.includes(s))),
		);
	}, [list, q, tag]);

	return (
		<div id="page" className="rwsb-page rwws-root">
			<div className="rwsb-wrap">
			<header className="rwsb-head">
				<h1>Templates</h1>
				<div className="search rwtp-search">
					<Search className="lucide" />
					<input placeholder="Search templates..." aria-label="Search templates" value={q} onChange={(e) => { setQ(e.target.value); setLimit(30); }} />
				</div>
			</header>
			<TemplatesHero
				loading={templates.isLoading}
				stats={[
					["Templates", String(list.length)],
					["Tags", String(tagCount)],
					["Showing", String(filtered.length)],
				]}
			/>
			{tags.length > 0 && (
				<div className="rwws-tp-tags">
					<button type="button" className={cx("rwws-tp-tag", !tag && "on")} onClick={() => setTag(null)}>All</button>
					{tags.map((g) => (
						<button key={g} type="button" className={cx("rwws-tp-tag", tag === g && "on")} onClick={() => { setTag(tag === g ? null : g); setLimit(30); }}>{g}</button>
					))}
				</div>
			)}

			{templates.isLoading ? (
				<div className="rwws-tp-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton" style={{ height: 152 }} />)}</div>
			) : templates.isError ? (
				<div className="empty" style={{ marginTop: 20 }}>Could not load the template catalog: {templates.error.message}</div>
			) : filtered.length === 0 ? (
				<div className="empty" style={{ marginTop: 20 }}>No templates match "{q}"</div>
			) : (
				<>
					<div className="rwws-tp-grid">
						{filtered.slice(0, limit).map((t) => (
							<div key={t.id} className="rwws-tp-card">
								<header>
									<span className="ico">{t.logo ? <img src={`${BASE}/blueprints/${t.id}/${t.logo}`} alt="" loading="lazy" /> : <PanelsTopLeft className="lucide" />}</span>
									<span className="nm">
										<b>{t.name}</b>
										{t.version && <span className="v mono">{t.version}</span>}
									</span>
									{t.links?.github && (
										<a className="icon-btn sm" href={t.links.github} target="_blank" rel="noreferrer" aria-label={`${t.name} source`}><ExternalLink className="lucide" /></a>
									)}
								</header>
								<p>{t.description}</p>
								<footer>
									<span className="tags">
										{(t.tags ?? []).slice(0, 3).map((g) => <span key={g}>{g}</span>)}
									</span>
									<button type="button" className="btn sm" onClick={() => setDeploying(t)}><Rocket className="lucide" />Deploy</button>
								</footer>
							</div>
						))}
					</div>
					{filtered.length > limit && (
						<div style={{ textAlign: "center", marginTop: 20 }}>
							<button type="button" className="btn" onClick={() => setLimit((l) => l + 30)}>Show more ({filtered.length - limit})</button>
						</div>
					)}
				</>
			)}

			</div>
			<DeployDialog template={deploying} onClose={() => setDeploying(null)} />
		</div>
	);
}

function TemplatesHero({ stats, loading }: { stats: [string, string][]; loading: boolean }) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		if (!ref.current) return;
		return pixelHarbor(ref.current, { px: 3, seed: 21 });
	}, []);
	return (
		<section className="rwsb-hero rwtp-hero">
			<div className="rwsb-hero-art" aria-hidden="true"><canvas ref={ref} /></div>
			<div className="rwsb-hero-body">
				<dl className="rwsb-stats">
					{stats.map(([k, v]) => (
						<div key={k}>
							<dt>{k}</dt>
							<dd className={cx(loading && "muted")}>{loading ? "—" : v}</dd>
						</div>
					))}
				</dl>
			</div>
		</section>
	);
}

function DeployDialog({ template, onClose }: { template: Tpl | null; onClose: () => void }) {
	const router = useRouter();
	const utils = api.useUtils();
	const { data: projects } = api.project.all.useQuery();
	const { data: servers } = api.server.buildServers.useQuery(undefined, { retry: false });
	const deploy = api.compose.deployTemplate.useMutation();
	const [projectId, setProjectId] = useState<string>("");
	const [envId, setEnvId] = useState<string>("");
	const [serverId, setServerId] = useState<string>("");
	const project = projects?.find((p) => p.projectId === projectId) ?? projects?.[0];
	const env = project?.environments.find((e) => e.environmentId === envId) ?? project?.environments.find((e) => e.isDefault) ?? project?.environments[0];
	const server = servers?.find((s) => s.serverId === serverId);

	const run = async () => {
		if (!template || !env || !project) return;
		try {
			await deploy.mutateAsync({ environmentId: env.environmentId, id: template.id, serverId: server?.serverId });
			await utils.project.all.invalidate();
			toast.success(`${template.name} added to ${project.name}`);
			onClose();
			router.push(`/project/${project.projectId}?environmentId=${env.environmentId}`);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<Dialog open={!!template} onClose={onClose}>
			<DialogHead title={`Deploy ${template?.name ?? ""}`} onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: "0 0 20px", fontSize: 14 }}>{template?.description}</p>
				<div className="rwws-field">
					<label className="field-label">Project</label>
					<Menu label="Project" triggerClassName="select input" width={512} trigger={<><span>{project?.name ?? "No projects"}</span><ChevronDown className="lucide" /></>}>
						{projects?.map((p) => (
							<button key={p.projectId} type="button" className={cx("mi", p.projectId === project?.projectId && "sel")} onClick={() => { setProjectId(p.projectId); setEnvId(""); }}>
								{p.name}<span className="right">{p.environments.length} env</span>
							</button>
						))}
					</Menu>
				</div>
				<div className="rwws-field">
					<label className="field-label">Environment</label>
					<Menu label="Environment" triggerClassName="select input" width={512} trigger={<><span>{env?.name ?? "—"}</span><ChevronDown className="lucide" /></>}>
						{project?.environments.map((e) => (
							<button key={e.environmentId} type="button" className={cx("mi", e.environmentId === env?.environmentId && "sel")} onClick={() => setEnvId(e.environmentId)}>{e.name}</button>
						))}
					</Menu>
				</div>
				{!!servers?.length && (
					<div className="rwws-field">
						<label className="field-label">Server</label>
						<Menu label="Server" triggerClassName="select input" width={512} trigger={<><span>{server?.name ?? "Skyline server"}</span><ChevronDown className="lucide" /></>}>
							<button type="button" className={cx("mi", !server && "sel")} onClick={() => setServerId("")}>Skyline server</button>
							{servers.map((s) => (
								<button key={s.serverId} type="button" className={cx("mi", s.serverId === server?.serverId && "sel")} onClick={() => setServerId(s.serverId)}>{s.name}<span className="right">{s.ipAddress}</span></button>
							))}
						</Menu>
					</div>
				)}
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!env || deploy.isPending} onClick={run}>
					<Rocket className="lucide" />{deploy.isPending ? "Deploying…" : "Deploy Template"}
				</button>
			</div>
		</Dialog>
	);
}
