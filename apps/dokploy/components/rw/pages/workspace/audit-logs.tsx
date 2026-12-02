import { ArrowLeft, ArrowRight, Box, Check, Clock } from "lucide-react";
import { useMemo, useState } from "react";
import { cx } from "@/components/rw/lib";
import { Avatar, useMe } from "@/components/rw/shell";
import { Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { WsHead } from "./common";

const RANGES: [number, string][] = [
	[1, "Last 24 hours"],
	[7, "Last 7 days"],
	[30, "Last 30 days"],
	[0, "All time"],
];
const PAGE = 50;
const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
/** The app a change came from (MCP, CLI, API token), recorded by the audit helper as metadata.via. */
const viaName = (metadata: string | null) => {
	try {
		const via = (JSON.parse(metadata ?? "null") as { via?: { name?: unknown } } | null)?.via;
		return typeof via?.name === "string" ? via.name : undefined;
	} catch {
		return undefined;
	}
};
const fmt = (t: string | Date) =>
	new Date(t).toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" });

export function AuditLogsPage() {
	const me = useMe();
	const [days, setDays] = useState(0);
	const [offset, setOffset] = useState(0);
	const [off, setOff] = useState<Set<string>>(new Set());
	const from = useMemo(() => (days ? new Date(Date.now() - days * 864e5) : undefined), [days]);
	const q = api.auditLog.all.useQuery({ limit: PAGE, offset, from }, { retry: false });

	const events = useMemo(
		() =>
			(q.data?.logs ?? []).map((l) => ({
				id: l.id,
				t: l.createdAt,
				type: `${cap(l.resourceType)}.${l.action}`,
				resource: l.resourceName ?? undefined,
				by: l.userEmail,
				via: viaName(l.metadata),
			})),
		[q.data],
	);
	const types = useMemo(() => [...new Set(events.map((e) => e.type))].sort(), [events]);
	const list = events.filter((e) => !off.has(e.type));
	const total = q.data?.total ?? 0;

	return (
		<main className="rwws-wsp rwws-root">
			<WsHead title="Audit Logs" />
			<section style={{ paddingTop: 48 }}>
				<div className="rwws-al-bar">
					<Menu label="Time range" triggerClassName="rwws-al-range" width={220} trigger={<><Clock className="lucide" /><span>{RANGES.find(([d]) => d === days)?.[1]}</span></>}>
						{RANGES.map(([d, l]) => (
							<button key={d} type="button" className={cx("mi", d === days && "sel")} onClick={() => { setDays(d); setOffset(0); }}>{l}</button>
						))}
					</Menu>
					<span className="grow" />
					<Menu label="Events" triggerClassName="rwws-al-f" align="right" width={240} trigger={<>Events{off.size > 0 && <b>{types.length - off.size}</b>}</>}>
						<div className="mlabel">Events</div>
						{types.map((t) => (
							<button
								key={t}
								type="button"
								className="mi"
								data-keep
								onClick={() => setOff((s) => { const n = new Set(s); n.has(t) ? n.delete(t) : n.add(t); return n; })}
							>
								<span className={cx("checkbox", !off.has(t) && "on")}>{!off.has(t) && <Check className="lucide" style={{ width: 12, height: 12 }} />}</span>{t}
							</button>
						))}
					</Menu>
				</div>

				<div className="rwws-al-list">
					{list.length ? (
						list.map((e) => (
							<div key={e.id} className="rwws-al-ev">
								<div className="ts">{fmt(e.t)}</div>
								<div className="ln">
									<span className="ev">{e.type}</span>
									{e.resource && <span className="sv"><Box className="lucide" />{e.resource}</span>}
									<span className="by">{" "}by {e.by}</span>
									<span style={{ marginLeft: 4, display: "inline-flex" }}><Avatar size={16} initial={(e.by || "?").slice(0, 1).toUpperCase()} image={e.by === me.user?.email ? me.image : null} /></span>
									{e.via && <span className="by">{" "}via <span className="rwca-via">{e.via}</span></span>}
								</div>
							</div>
						))
					) : (
						<div className="rwws-dash rwws-al-empty">{q.isLoading ? "Loading…" : q.isError ? "Audit logs are visible to workspace owners and admins only" : "No audit log events in this range"}</div>
					)}
				</div>
				<div className="rwws-al-pg">
					<button type="button" disabled={offset + PAGE >= total} onClick={() => setOffset((o) => o + PAGE)}><ArrowLeft className="lucide" />Older</button>
					<button type="button" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - PAGE))}>Newer<ArrowRight className="lucide" /></button>
				</div>
			</section>
		</main>
	);
}
