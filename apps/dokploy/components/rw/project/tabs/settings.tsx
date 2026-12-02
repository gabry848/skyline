import { useCallback, useEffect, useRef, useState } from "react";
import { type CanvasService, cx } from "../../lib";
import { useServiceDetail } from "../service-data";
import type { TabProps } from ".";
import { buildSection, deploySection, hasBuild } from "./settings/deploy";
import { dangerSection } from "./settings/other";
import { type Detail, hay, type SecDef, SettingBlock, SettingsProvider, useSettingsCtx } from "./settings/kit";
import { networkingSection } from "./settings/networking";
import { scaleSection } from "./settings/scale";
import { sourceSection } from "./settings/source";

export function SettingsTab({ service: s }: TabProps) {
	const detail = useServiceDetail(s.type, s.id);
	if (!detail.data)
		return (
			<div className="rws-root">
				<div className="rws-skel">
					<div className="skeleton" style={{ height: 34 }} />
					<div className="skeleton" style={{ height: 66, maxWidth: 598 }} />
					<div className="skeleton" style={{ height: 66, maxWidth: 598 }} />
				</div>
			</div>
		);
	return <SettingsBody s={s} d={detail.data} />;
}

const isTyping = (t: EventTarget | null) => {
	const el = t as HTMLElement | null;
	return !!el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable);
};

function SettingsBody({ s, d }: { s: CanvasService; d: Detail }) {
	const x = useSettingsCtx(s, d);
	const rootRef = useRef<HTMLDivElement>(null);
	const filterRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const lockUntil = useRef(0);
	const [q, setQ] = useState("");
	const [active, setActive] = useState("source");

	const sections: SecDef[] = [sourceSection(x), networkingSection(x), scaleSection(x)];
	if (hasBuild(x)) sections.push(buildSection(x));
	sections.push(deploySection(x), dangerSection());

	const query = q.trim().toLowerCase();
	const shown = sections.map((sec) => {
		const secHit = !!query && sec.title.toLowerCase().includes(query);
		const vis = sec.sets.map((st) => !query || secHit || hay(st).includes(query));
		return { sec, vis, any: vis.some(Boolean) };
	});
	const anyShown = shown.some((v) => v.any);

	const body = () => rootRef.current?.closest(".svc-panel-body") as HTMLElement | null;
	const goTo = useCallback((id: string, smooth = true) => {
		const b = rootRef.current?.closest(".svc-panel-body") as HTMLElement | null;
		const sec = rootRef.current?.querySelector<HTMLElement>(`.rws-sec[data-sec="${id}"]`);
		if (!b || !sec) return;
		const top = sec.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop;
		b.scrollTo({ top: Math.max(0, top - (filterRef.current?.offsetHeight ?? 59) - 48), behavior: smooth ? "smooth" : "auto" });
	}, []);

	useEffect(() => {
		const b = body();
		const root = rootRef.current;
		if (!b || !root) return;
		const highlight = () => {
			if (Date.now() < lockUntil.current) return;
			const secs = [...root.querySelectorAll<HTMLElement>(".rws-sec:not(.rws-off)")];
			let act = secs[0];
			const lim = b.getBoundingClientRect().top + (filterRef.current?.offsetHeight ?? 59) + 120;
			for (const sec of secs) if (sec.getBoundingClientRect().top <= lim) act = sec;
			if (b.scrollTop + b.clientHeight >= b.scrollHeight - 2 && secs.length) act = secs[secs.length - 1];
			if (act?.dataset.sec) setActive(act.dataset.sec);
		};
		// A smooth jump outlasts any fixed delay, so the clicked entry stays lit until the scroll really ends
		// or the user takes over.
		const unlock = () => {
			lockUntil.current = 0;
		};
		b.addEventListener("scroll", highlight, { passive: true });
		b.addEventListener("scrollend", unlock);
		b.addEventListener("wheel", unlock, { passive: true });
		b.addEventListener("touchstart", unlock, { passive: true });
		highlight();
		return () => {
			b.removeEventListener("scroll", highlight);
			b.removeEventListener("scrollend", unlock);
			b.removeEventListener("wheel", unlock);
			b.removeEventListener("touchstart", unlock);
		};
	}, [query]);

	useEffect(() => {
		const hash = decodeURIComponent(location.hash.slice(1));
		if (hash && sections.some((v) => v.id === hash)) requestAnimationFrame(() => goTo(hash, false));
		else body()?.scrollTo({ top: 0 });
		// only on mount: later hash changes come from the index itself
	}, []);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
			if (document.querySelector(".menu.open, .overlay.open")) return;
			e.preventDefault();
			inputRef.current?.focus();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	const jump = (id: string) => {
		history.replaceState(history.state, "", `${location.pathname}${location.search}#${id}`);
		setActive(id);
		lockUntil.current = Date.now() + 3000;
		goTo(id);
	};

	return (
		<SettingsProvider value={x}>
			<div className="rws-root" ref={rootRef}>
				<div className="rws-filter" ref={filterRef}>
					<div className="rws-in">
						<input
							ref={inputRef}
							placeholder="Filter Settings..."
							autoComplete="off"
							aria-label="Filter settings"
							value={q}
							onChange={(e) => {
								const b = body();
								if (b && b.scrollTop > 0) b.scrollTop = 0;
								setQ(e.target.value);
							}}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									e.stopPropagation();
									setQ("");
									inputRef.current?.blur();
								}
							}}
						/>
						<button type="button" className="rws-slash" aria-label="Focus filter (/)" onClick={() => inputRef.current?.focus()}>/</button>
					</div>
				</div>
				<div className="rws-wrap">
					<div className="rws-tl">
						{shown.map(({ sec, vis, any }) => (
							<section key={sec.id} className={cx("rws-sec", !any && "rws-off")} data-sec={sec.id} id={`rws-${sec.id}`}>
								<div className={cx("rws-ico", sec.red && "red")}>{sec.icon}</div>
								{!sec.noH1 && (
									<h1 className="rws-h1">
										{sec.title}
										{sec.note}
									</h1>
								)}
								{sec.sets.map((st, i) => {
									const prevVisible = vis.slice(0, i).some(Boolean);
									return (
										<SettingBlock
											key={st.id}
											def={st}
											off={!vis[i]}
											mt={st.tight ? (prevVisible ? -20 : 0) : undefined}
											danger={sec.id === "danger"}
										/>
									);
								})}
							</section>
						))}
						{!anyShown && <div className="rws-empty">No settings match &quot;{q.trim()}&quot;</div>}
					</div>
					<aside className="rws-idx">
						{shown
							.filter((v) => v.any)
							.map(({ sec }) => (
								<a
									key={sec.id}
									href={`#${sec.id}`}
									className={cx(active === sec.id && "active")}
									onClick={(e) => {
										e.preventDefault();
										jump(sec.id);
									}}
								>
									{sec.title}
								</a>
							))}
					</aside>
				</div>
			</div>
		</SettingsProvider>
	);
}
