/* Pixel-art desert at night (same palette as pixel-art.ts): moon, layered dunes, a glowing sandbox crate
   with a blinking prompt, twinkling stars and an occasional shooting star. Deterministic per seed. */

const C = {
	black: "#000000",
	n0: "#02040b",
	n1: "#040a1a",
	n2: "#07132e",
	n3: "#0b1d45",
	n4: "#10285e",
	b0: "#0b3a8c",
	b1: "#155dfc",
	b2: "#2b7fff",
	b3: "#51a2ff",
	b4: "#8ec5ff",
	b5: "#bedbff",
	white: "#ffffff",
	t1: "#0e0e11",
	t2: "#141418",
	t3: "#1c1c21",
	t4: "#27272a",
};

function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Twinkle = { x: number; y: number; c: string; ph: number; sp: number };
export type CrateState = "running" | "creating" | "stopped";
export const MAX_CRATES = 8;
const CW = 14;
const CH = 8;

function drawCrate(P: (x: number, y: number, c: string) => void, bx: number, by: number, state: CrateState) {
	const off = state === "stopped";
	for (let y = by - CH; y < by; y++)
		for (let x = bx; x < bx + CW; x++) {
			const edge = x === bx || x === bx + CW - 1 || y === by - 1;
			P(x, y, off ? (edge ? C.t4 : (y - (by - CH)) % 3 === 0 ? C.t3 : C.t2) : edge ? C.b2 : (y - (by - CH)) % 3 === 0 ? C.b0 : C.n4);
		}
	for (let x = bx - 1; x <= bx + CW; x++) P(x, by - CH - 1, off ? C.t4 : C.b3);
	if (off) return;
	for (let x = bx + 2; x < bx + CW - 2; x++) P(x, by - CH - 2, x & 1 ? C.b4 : C.b3);
	for (let x = bx + 3; x < bx + CW - 3; x += 2) P(x, by - CH - 3, C.b1);
}

const ROBOT = [".A...", ".BBB.", ".BEB.", ".BBB.", "WWWWW", ".WWW."];

export function pixelDunes(canvas: HTMLCanvasElement, opt: { px?: number; seed?: number; crates?: CrateState[]; robot?: boolean; moonX?: number } = {}) {
	const PX = opt.px ?? 3;
	const seed = opt.seed ?? 5;
	const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const ctx = canvas.getContext("2d");
	if (!ctx) return () => {};
	let W = 0;
	let H = 0;
	let base: HTMLCanvasElement | null = null;
	let stars: Twinkle[] = [];
	let cursor = { x: 0, y: 0 };
	let ground: number[] = [];
	let crates: { x: number; y: number; state: CrateState }[] = [];
	let raf = 0;
	let last = 0;
	const t0 = performance.now();

	const build = () => {
		const r = canvas.getBoundingClientRect();
		W = Math.max(40, Math.ceil(r.width / PX));
		H = Math.max(30, Math.ceil(r.height / PX));
		canvas.width = W;
		canvas.height = H;
		base = document.createElement("canvas");
		base.width = W;
		base.height = H;
		const g = base.getContext("2d");
		if (!g) return;
		const rand = rng(seed);
		const P = (x: number, y: number, c: string) => {
			g.fillStyle = c;
			g.fillRect(x | 0, y | 0, 1, 1);
		};

		g.fillStyle = C.black;
		g.fillRect(0, 0, W, H);
		const bands = [C.n0, C.n1, C.n2, C.n3];
		const top = Math.round(H * 0.25);
		const hz = Math.round(H * 0.72);
		for (let y = top; y < hz; y++) {
			const k = ((y - top) / (hz - top)) * bands.length;
			const i = Math.min(bands.length - 1, Math.floor(k));
			const f = k - i;
			for (let x = 0; x < W; x++) P(x, y, f > 0.5 && (x + y) & 1 && i + 1 < bands.length ? bands[i + 1]! : bands[i]!);
		}

		stars = [];
		const n = Math.round((W * hz) / 200);
		for (let i = 0; i < n; i++) {
			const y = Math.floor(rand() ** 1.5 * (hz - 6));
			const x = Math.floor(rand() * W);
			const c = rand() < 0.2 ? C.b4 : rand() < 0.6 ? C.white : C.b5;
			P(x, y, c);
			if (rand() < 0.25) stars.push({ x, y, c, ph: rand() * 6.28, sp: 0.6 + rand() * 1.4 });
		}

		// crescent moon, top left
		const mr = Math.max(5, Math.round(H * 0.12));
		const mx = Math.round(W * (opt.moonX ?? 0.16));
		const my = Math.round(H * 0.24);
		for (let y = -mr; y <= mr; y++)
			for (let x = -mr; x <= mr; x++) {
				if (Math.hypot(x, y) > mr) continue;
				if (Math.hypot(x + mr * 0.45, y - mr * 0.25) < mr * 0.9) continue;
				const edge = Math.hypot(x, y) > mr - 1.2;
				P(mx + x, my + y, edge ? C.b4 : (x + y) & 1 ? C.white : C.b5);
			}

		// three dune layers, back to front; each crest gets a lit rim
		const dune = (baseY: number, amp: number, freq: number, phase: number, fill: string, rim: string, dark: string) => {
			for (let x = 0; x < W; x++) {
				const crest = Math.round(baseY - amp * (0.6 * Math.sin(x * freq + phase) + 0.4 * Math.sin(x * freq * 2.3 + phase * 1.7)));
				for (let y = crest; y < H; y++) {
					const shade = y > crest + 1 && ((x * 3 + y * 5) % 11 === 0) ? dark : fill;
					P(x, y, y === crest ? rim : shade);
				}
			}
		};
		dune(Math.round(H * 0.7), H * 0.06, 0.05, 1.3, C.n2, C.n4, C.n1);
		dune(Math.round(H * 0.8), H * 0.07, 0.035, 4.1, C.t2, C.b0, C.t1);
		dune(Math.round(H * 0.92), H * 0.05, 0.06, 2.2, C.t1, C.n4, C.black);

		// cacti silhouettes on the middle dune
		for (const fx of [0.08, 0.86, 0.93]) {
			const cx = Math.round(W * fx);
			const ch = 6 + Math.floor(rand() * 5);
			const cy = Math.round(H * 0.8) + 2;
			for (let y = cy - ch; y < cy; y++) P(cx, y, C.t4);
			for (let y = cy - ch + 2; y < cy - ch + 5; y++) P(cx - 2, y, C.t4);
			P(cx - 1, cy - ch + 4, C.t4);
			for (let y = cy - ch + 3; y < cy - ch + 6; y++) P(cx + 2, y, C.t4);
			P(cx + 1, cy - ch + 5, C.t4);
		}

		ground = [];
		for (let x = 0; x < W; x++) ground.push(Math.round(H * 0.92 - H * 0.05 * (0.6 * Math.sin(x * 0.06 + 2.2) + 0.4 * Math.sin(x * 0.06 * 2.3 + 2.2 * 1.7))));
		crates = [];
		if (!opt.crates) {
			drawCrate(P, Math.round(W * 0.7), Math.round(H * 0.86), "running");
			cursor = { x: Math.round(W * 0.7) + 5, y: Math.round(H * 0.86) - 16 };
			return;
		}
		const shown = opt.crates.slice(0, MAX_CRATES);
		const left = Math.round(W * 0.5);
		const span = Math.round(W * 0.46);
		if (!shown.length) {
			// empty sandpit: a dashed outline where crates would stand
			const by = Math.round(H * 0.86);
			const x0 = left + Math.round(span / 2) - 12;
			for (let x = x0; x < x0 + 24; x++) if (x % 3) P(x, by, C.b0);
			for (let y = by - 6; y < by; y++) if (y % 2) { P(x0, y, C.b0); P(x0 + 23, y, C.b0); }
			cursor = { x: x0 + 9, y: by - 12 };
			return;
		}
		const step = Math.min(20, Math.floor(span / shown.length));
		const start = left + Math.round((span - step * shown.length) / 2);
		shown.forEach((state, i) => {
			const bx = start + i * step;
			const by = Math.round(H * 0.86) + (i % 2) * 2;
			drawCrate(P, bx, by, state);
			crates.push({ x: bx, y: by, state });
		});
		const lit = crates.find((c) => c.state === "running") ?? crates[0]!;
		cursor = { x: lit.x + 5, y: lit.y - 16 };
	};

	const frame = (now: number) => {
		if (!base) return;
		const t = (now - t0) / 1000;
		ctx.drawImage(base, 0, 0);
		for (const s of stars) {
			const v = Math.sin(t * s.sp * 2 + s.ph);
			if (v < -0.3) {
				ctx.fillStyle = C.black;
				ctx.fillRect(s.x, s.y, 1, 1);
			}
		}
		// blinking ">_" prompt above the crate
		ctx.fillStyle = C.b4;
		ctx.fillRect(cursor.x, cursor.y, 1, 1);
		ctx.fillRect(cursor.x + 1, cursor.y + 1, 1, 1);
		ctx.fillRect(cursor.x, cursor.y + 2, 1, 1);
		if (Math.floor(t * 2) % 2 === 0) {
			ctx.fillStyle = C.white;
			ctx.fillRect(cursor.x + 3, cursor.y + 2, 3, 1);
		}
		for (const c of crates) {
			if (c.state !== "creating" || Math.floor(t * 3) % 2) continue;
			ctx.fillStyle = C.n4;
			ctx.fillRect(c.x + 2, c.y - CH - 2, CW - 4, 2);
		}
		if (opt.robot && ground.length) {
			// patrols the right half of the scene, turning at each end
			const lo = Math.round(W * 0.48);
			const range = Math.max(10, Math.round(W * 0.48));
			const d = (t * 5) % (range * 2);
			const fwd = d < range;
			const rx = lo + Math.round(fwd ? d : range * 2 - d);
			const ry = (ground[Math.min(W - 1, rx + 2)] ?? H) - ROBOT.length;
			const stepUp = Math.floor(t * 4) % 2;
			ROBOT.forEach((row, y) => {
				[...(fwd ? row : [...row].reverse().join(""))].forEach((ch, x) => {
					if (ch === ".") return;
					if (ch === "A" && Math.floor(t * 1.5) % 2) return;
					ctx.fillStyle = ch === "B" ? C.b2 : ch === "E" ? C.white : ch === "A" ? C.b4 : C.b5;
					ctx.fillRect(rx + x, ry + y - stepUp * (y < 4 ? 1 : 0), 1, 1);
				});
			});
			ctx.fillStyle = C.t4;
			ctx.fillRect(rx + 1 + stepUp, ry + ROBOT.length, 1, 1);
			ctx.fillRect(rx + 3 - stepUp, ry + ROBOT.length, 1, 1);
		}
		// shooting star every 7 s, crossing the upper sky
		const k = (t % 7) / 7;
		if (k < 0.18) {
			const u = k / 0.18;
			const x = Math.round(W * (0.35 + u * 0.5));
			const y = Math.round(H * (0.08 + u * 0.18));
			for (let i = 0; i < 8; i++) {
				ctx.fillStyle = i === 0 ? C.white : i < 3 ? C.b4 : C.b1;
				ctx.fillRect(x - i, y - Math.round(i * 0.4), 1, 1);
			}
		}
	};

	const loop = (now: number) => {
		if (now - last > 80) {
			frame(now);
			last = now;
		}
		raf = requestAnimationFrame(loop);
	};
	build();
	frame(performance.now());
	if (!reduce) raf = requestAnimationFrame(loop);
	const ro = new ResizeObserver(() => {
		build();
		frame(performance.now());
	});
	ro.observe(canvas);
	return () => {
		cancelAnimationFrame(raf);
		ro.disconnect();
	};
}
