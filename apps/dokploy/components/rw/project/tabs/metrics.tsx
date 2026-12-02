import { useMemo, useState } from "react";
import { api } from "@/utils/api";
import { cx } from "../../lib";
import {
	BarLegend,
	type BarSide,
	Card,
	type Frame,
	fmtBytes,
	fmtCores,
	gapFor,
	historyNote,
	LayoutToggle,
	Legend,
	LineChart,
	LiveButton,
	levels,
	PairBars,
	type Pt,
	RangeMenu,
	toPts,
	useHistoryRange,
	useWidth,
} from "../metric-history";
import type { TabProps } from ".";

const NET: [BarSide, BarSide] = [
	{ label: "Egress", color: "#5E8EED", pick: (p) => p.netTx },
	{ label: "Ingress", color: "#C9A33A", pick: (p) => p.netRx },
];
const DISK: [BarSide, BarSide] = [
	{ label: "Write", color: "#E07A9B", pick: (p) => p.diskWrite },
	{ label: "Read", color: "#5AA6A7", pick: (p) => p.diskRead },
];
const maxOf = (pts: Pt[], picks: ((p: Pt) => number | null)[]) => {
	let m = 0;
	for (const p of pts) for (const pick of picks) m = Math.max(m, pick(p) ?? 0);
	return m;
};

export function MetricsTab({ service: s }: TabProps) {
	const r = useHistoryRange(60);
	const [layout, setLayout] = useState<"grid" | "list">("grid");
	const [on, setOn] = useState<Record<string, boolean>>({
		cpu: true,
		cpuMax: true,
		mem: true,
		memMax: true,
		memLimit: false,
	});
	const toggle = (k: string) => setOn((o) => ({ ...o, [k]: !o[k] }));

	const q = api.rw.serviceMetrics.useQuery(
		{
			services: [{ type: s.type, id: s.id }],
			from: new Date(r.start),
			to: new Date(r.end),
		},
		{
			placeholderData: (prev) => prev,
			refetchOnWindowFocus: false,
			retry: false,
		},
	);
	const pts = useMemo(() => toPts(q.data?.series[s.id]), [q.data, s.id]);
	const step = q.data?.step;
	const gap = gapFor(step);

	const { ref: grid, width: gw } = useWidth<HTMLDivElement>();
	const W = Math.max(
		200,
		Math.floor((layout === "list" ? gw : (gw - 24) / 2) - 34),
	);
	const f: Frame = { W, start: r.start, end: r.end };

	const cpuPicks = [
		(p: Pt) => p.cpu,
		...(on.cpuMax ? [(p: Pt) => p.cpuMax] : []),
	];
	const cpuLv = levels(maxOf(pts, cpuPicks), 5, 0.01);
	const memPicks = [
		(p: Pt) => p.mem,
		...(on.memMax ? [(p: Pt) => p.memMax] : []),
		...(on.memLimit ? [(p: Pt) => p.memLimit] : []),
	];
	const memLv = levels(maxOf(pts, memPicks), 5, 1e6);
	const hasLimit = pts.some((p) => p.memLimit !== null);

	const inRange = pts.filter((p) => p.t >= r.start && p.t <= r.end);
	const status = q.error
		? q.error.message
		: q.isLoading
			? "Loading metrics…"
			: !inRange.length
				? null
				: historyNote(inRange[0]?.t, r.start, r.end, step);

	return (
		<div className="rwm">
			<div className="rwm-bar">
				<div className="rwm-left">
					{status && <span className="rwm-status">{status}</span>}
				</div>
				<LayoutToggle layout={layout} setLayout={setLayout} />
				<RangeMenu r={r} />
				<LiveButton r={r} />
			</div>
			<div ref={grid} className={cx("rwm-grid", layout === "list" && "list")}>
				{gw > 0 && (
					<>
						<Card
							title="CPU"
							legend={
								<Legend
									items={[
										{ key: "cpu", label: "Avg", color: "#5E8EED" },
										{
											key: "cpuMax",
											label: "Max",
											color: "#9DB8F2",
											title: "Highest sample in each interval",
										},
									]}
									on={on}
									toggle={toggle}
								/>
							}
						>
							<LineChart
								f={f}
								pts={pts}
								gap={gap}
								lv={cpuLv}
								fmt={(v) => fmtCores(v, cpuLv[1])}
								tip={(v) => fmtCores(v)}
								lines={[
									...(on.cpuMax
										? [
												{
													key: "cpuMax",
													label: "Max",
													color: "#9DB8F2",
													pick: (p: Pt) => p.cpuMax,
													area: true,
													faint: true,
												},
											]
										: []),
									...(on.cpu
										? [
												{
													key: "cpu",
													label: "Avg",
													color: "#5E8EED",
													pick: (p: Pt) => p.cpu,
												},
											]
										: []),
								]}
							/>
						</Card>
						<Card
							title="Memory"
							legend={
								<Legend
									items={[
										{ key: "mem", label: "Avg", color: "#2b7fff" },
										{
											key: "memMax",
											label: "Max",
											color: "#8DB8FF",
											title: "Highest sample in each interval",
										},
										...(hasLimit
											? [
													{
														key: "memLimit",
														label: "Limit",
														color: "#9f9fa4",
														title:
															"Limit reported by Docker; without a memory limit this is the server's RAM",
													},
												]
											: []),
									]}
									on={on}
									toggle={toggle}
								/>
							}
						>
							<LineChart
								f={f}
								pts={pts}
								gap={gap}
								lv={memLv}
								fmt={fmtBytes}
								tip={fmtBytes}
								step
								lines={[
									...(on.memLimit
										? [
												{
													key: "memLimit",
													label: "Limit",
													color: "#9f9fa4",
													pick: (p: Pt) => p.memLimit,
													dash: true,
													faint: true,
												},
											]
										: []),
									...(on.memMax
										? [
												{
													key: "memMax",
													label: "Max",
													color: "#8DB8FF",
													pick: (p: Pt) => p.memMax,
													area: true,
													faint: true,
												},
											]
										: []),
									...(on.mem
										? [
												{
													key: "mem",
													label: "Avg",
													color: "#2b7fff",
													pick: (p: Pt) => p.mem,
												},
											]
										: []),
								]}
							/>
						</Card>
						<Card title="Network Traffic" foot={<BarLegend pair={NET} />}>
							<PairBars f={f} pts={pts} pair={NET} />
						</Card>
						<Card title="Disk I/O" foot={<BarLegend pair={DISK} />}>
							<PairBars f={f} pts={pts} pair={DISK} />
						</Card>
					</>
				)}
			</div>
		</div>
	);
}
