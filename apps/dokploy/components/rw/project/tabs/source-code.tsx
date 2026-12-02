import { Clock, ExternalLink, LayoutTemplate, Webhook } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { FN_CODE_KEY, FN_TEMPLATES, FUNCTION_IMAGE, type FnTemplate, fromB64, parseEnv } from "@/lib/rw-features";
import { api } from "@/utils/api";
import { useServiceActions, useServiceDetail } from "../service-data";
import { useStaged } from "../staged";
import type { TabProps } from ".";

const SourceEditor = dynamic(() => import("./source-editor"), {
	ssr: false,
	loading: () => <div className="skeleton" style={{ margin: 24, height: 320 }} />,
});

const CHIP_ICON: Record<FnTemplate, typeof Webhook> = { rest: Webhook, jsx: LayoutTemplate, cron: Clock };

/* Edits survive tab switches while they sit in the staged-changes bar. */
const drafts = new Map<string, string>();

const lines = (s: string) => (s ? s.replace(/\n$/, "").split("\n").length : 0);

export function SourceCodeTab({ service: s }: TabProps) {
	const detail = useServiceDetail("application", s.id);
	const actions = useServiceActions("application");
	const save = api.rw.saveFunctionCode.useMutation();
	const { stage, discard, pendingFor } = useStaged();
	const stagedId = `fn-src:${s.id}`;
	const serviceKey = `${s.type}:${s.id}`;
	const pending = pendingFor(serviceKey).find((c) => c.id === stagedId);

	const env = detail.data?.env as string | undefined;
	const saved = useMemo(() => {
		const b64 = parseEnv(env)[FN_CODE_KEY];
		try {
			return b64 ? fromB64(b64) : "";
		} catch {
			return "";
		}
	}, [env]);
	const [draft, setDraft] = useState<string | null>(() => drafts.get(stagedId) ?? null);
	const code = draft ?? saved;
	const timer = useRef<number>(0);

	const wasPending = useRef(!!pending);
	useEffect(() => {
		// Deployed or discarded from the staged bar: fall back to the saved source.
		if (wasPending.current && !pending) {
			drafts.delete(stagedId);
			setDraft(null);
		}
		wasPending.current = !!pending;
	}, [pending, stagedId]);

	const edit = (v: string) => {
		setDraft(v);
		drafts.set(stagedId, v);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			if (v === saved) {
				discard(stagedId);
				return;
			}
			stage({
				id: stagedId,
				serviceKey,
				serviceName: s.name,
				label: "Source code",
				from: `index.tsx · ${lines(saved)} lines`,
				to: `index.tsx · ${lines(v)} lines`,
				apply: async () => {
					await save.mutateAsync({ applicationId: s.id, code: v });
					await detail.refetch();
				},
				redeploy: () => actions.call("deploy", s.id),
			});
		}, 250);
	};
	useEffect(() => () => window.clearTimeout(timer.current), []);

	const loadTemplate = (k: FnTemplate) => {
		edit(FN_TEMPLATES[k].code);
		toast.success(`Loaded the ${FN_TEMPLATES[k].label} template`, { description: "Review it, then deploy the staged change" });
	};

	const dom = s.domains[0];
	const url = dom ? `${dom.https ? "https" : "http"}://${dom.host}` : null;

	return (
		<div className="rwx-src">
			<div className="rwx-src-bar">
				<span className="file">index.tsx</span>
				<span>Bun · TypeScript</span>
				<span className="muted mono" style={{ fontSize: 12 }}>{FUNCTION_IMAGE}</span>
				{draft !== null && draft !== saved && <span className="edited">Edited</span>}
				<span className="grow" />
				{draft !== null && draft !== saved && (
					<button type="button" className="btn sm ghost" onClick={() => { discard(stagedId); drafts.delete(stagedId); setDraft(null); }}>Discard</button>
				)}
				{url && (
					<a className="btn sm" href={url} target="_blank" rel="noreferrer"><ExternalLink className="lucide" />Open</a>
				)}
			</div>
			<div className="rwx-src-editor">
				{detail.isLoading && !detail.data ? <div className="skeleton" style={{ margin: 24, height: 320 }} /> : <SourceEditor value={code} onChange={edit} />}
			</div>
			<div className="rwx-tpl-bar">
				<span className="muted">Start from a template</span>
				{(Object.keys(FN_TEMPLATES) as FnTemplate[]).map((k) => {
					const Icon = CHIP_ICON[k];
					return (
						<button key={k} type="button" className="rwx-chip" onClick={() => loadTemplate(k)}>
							<Icon className="lucide" />
							{FN_TEMPLATES[k].label}
						</button>
					);
				})}
			</div>
		</div>
	);
}
