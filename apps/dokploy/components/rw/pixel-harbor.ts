/* Pixel-art harbor at night (same palette as pixel-art.ts): a container ship being loaded by a gantry crane,
   a lighthouse sweeping its beam, the moon reflected on the water. Deterministic per seed. */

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
	t5: "#3f3f46",
};

const BOX_COLORS = [C.b0, C.b1, C.b2, C.n4, C.b3, C.t5];

function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Star = { x: number; y: number; ph: number; sp: number };
type Rect = { x: number; y: number; w: number; h: number };

const BOX_W = 6;
const BOX_H = 3;

export function pixelHarbor(canvas: HTMLCanvasElement, opt: { px?: number; seed?: number } = {}) {
	const PX = opt.px ?? 3;
	const seed = opt.seed ?? 3;
	const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const ctx = canvas.getContext("2d");
	if (!ctx) return () => {};
	let W = 0;
	let H = 0;
	let hz = 0;
	let base: HTMLCanvasElement | null = null;
	let stars: Star[] = [];
	let moon = { x: 0, y: 0, r: 0 };
	let lamp = { x: 0, y: 0 };
	let crane = { boomY: 0, dockX: 0, dockY: 0, targetX: 0, targetY: 0, color: C.b2 };
	let glints: Rect[] = [];
	let raf = 0;
	let last = 0;
	const t0 = performance.now();

	const fill = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: string) => {
		g.fillStyle = c;
		g.fillRect(x | 0, y | 0, w | 0, h | 0);
	};
	const drawBox = (g: CanvasRenderingContext2D, x: number, y: number, c: string) => {
		fill(g, x, y, BOX_W, BOX_H, c);
		fill(g, x, y, 1, BOX_H, C.t2);
		fill(g, x + 2, y + 1, 1, 1, C.t2);
		fill(g, x + 4, y + 1, 1, 1, C.t2);
	};

	const build = () => {
		const r = canvas.getBoundingClientRect();
		W = Math.max(60, Math.ceil(r.width / PX));
		H = Math.max(36, Math.ceil(r.height / PX));
		canvas.width = W;
		canvas.height = H;
		base = document.createElement("canvas");
		base.width = W;
		base.height = H;
		const g = base.getContext("2d");
		if (!g) return;
		const rand = rng(seed);
		hz = Math.round(H * 0.72);

		fill(g, 0, 0, W, H, C.black);
		const bands = [C.n0, C.n1, C.n2, C.n3];
		const top = Math.round(H * 0.2);
		for (let y = top; y < hz; y++) {
			const k = ((y - top) / (hz - top)) * bands.length;
			const i = Math.min(bands.length - 1, Math.floor(k));
			const f = k - i;
			for (let x = 0; x < W; x++) fill(g, x, y, 1, 1, f > 0.5 && (x + y) & 1 && i + 1 < bands.length ? bands[i + 1]! : bands[i]!);
		}

		stars = [];
		const n = Math.round((W * hz) / 190);
		for (let i = 0; i < n; i++) {
			const y = Math.floor(rand() ** 1.5 * (hz - 10));
			const x = Math.floor(rand() * W);
			fill(g, x, y, 1, 1, rand() < 0.2 ? C.b4 : rand() < 0.6 ? C.white : C.b5);
			if (rand() < 0.25) stars.push({ x, y, ph: rand() * 6.28, sp: 0.6 + rand() * 1.4 });
		}

		// full moon with a dithered terminator
		const mr = Math.max(4, Math.round(H * 0.11));
		moon = { x: Math.round(W * 0.5), y: Math.round(H * 0.3), r: mr };
		for (let y = -mr; y <= mr; y++)
			for (let x = -mr; x <= mr; x++) {
				const d = Math.hypot(x, y);
				if (d > mr) continue;
				const lit = -x - y * 0.4;
				let c = d > mr - 1 ? C.b4 : lit > mr * 0.2 ? C.white : C.b5;
				if (lit < -mr * 0.35 && (x + y) & 1) c = C.b4;
				if ((x === -1 && y === 1) || (x === 2 && y === -2) || (x === 1 && y === 2)) c = C.b4;
				fill(g, moon.x + x, moon.y + y, 1, 1, c);
			}

		// distant headland on the left, under the text fade
		for (let x = 0; x < W * 0.4; x++) {
			const h = Math.round(H * 0.07 * (0.6 + 0.4 * Math.sin(x * 0.08)) * (1 - x / (W * 0.4)));
			fill(g, x, hz - h, 1, h, C.n2);
		}

		// sea
		for (let y = hz; y < H; y++) {
			const c = y - hz < 3 ? C.n2 : y - hz < 8 ? C.n1 : C.n0;
			fill(g, 0, y, W, 1, c);
		}
		fill(g, 0, hz, W, 1, C.n3);

		// lighthouse on a rock
		const lx = Math.round(W * 0.6);
		const lh = Math.max(9, Math.round(H * 0.24));
		for (let x = lx - 5; x <= lx + 5; x++) {
			const h = 3 - Math.floor(Math.abs(x - lx) / 2);
			if (h > 0) fill(g, x, hz - h + 1, 1, h, C.t3);
		}
		for (let y = hz - lh; y < hz - 1; y++) {
			const w = y < hz - lh + 3 ? 3 : 3 + (y > hz - lh / 2 ? 1 : 0);
			const stripe = Math.floor((y - (hz - lh)) / 3) % 2 === 0;
			fill(g, lx - Math.floor(w / 2), y, w, 1, stripe ? C.b5 : C.b1);
		}
		fill(g, lx - 2, hz - lh - 1, 5, 1, C.t5);
		fill(g, lx - 1, hz - lh - 4, 3, 3, C.t4);
		fill(g, lx - 1, hz - lh - 5, 3, 1, C.t5);
		lamp = { x: lx, y: hz - lh - 3 };

		// dock and gantry crane on the right
		const dockX = Math.round(W * 0.9);
		fill(g, dockX, hz - 2, W - dockX, 2, C.t4);
		fill(g, dockX, hz - 2, W - dockX, 1, C.t5);
		for (let x = dockX + 1; x < W; x += 4) fill(g, x, hz, 1, 3, C.t3);
		const towerX = Math.round(W * 0.95);
		const boomY = Math.max(3, Math.round(H * 0.16));
		for (let y = boomY; y < hz - 2; y++) {
			fill(g, towerX, y, 1, 1, C.t5);
			fill(g, towerX + 3, y, 1, 1, C.t5);
			if (y % 4 === 0) fill(g, towerX + 1, y, 2, 1, C.t4);
		}
		const boomX0 = Math.round(W * 0.7);
		fill(g, boomX0, boomY, W - boomX0, 1, C.t5);
		for (let x = boomX0; x < W; x += 3) fill(g, x, boomY + 1, 1, 1, C.t4);
		fill(g, towerX - 1, boomY - 3, 6, 3, C.t4);
		glints = [{ x: towerX + 1, y: boomY - 4, w: 1, h: 1 }];

		// container ship: hull, bridge at the stern, stacked containers
		const sx = Math.round(W * 0.66);
		const sl = Math.max(30, dockX - sx - 3);
		const deck = hz - 2;
		for (let y = deck; y < hz + 2; y++) {
			const inset = y >= hz ? y - hz + 1 : 0;
			fill(g, sx + inset, y, sl - inset * 2, 1, y === deck ? C.t5 : y === hz ? C.b0 : C.t3);
		}
		fill(g, sx - 1, deck - 1, 3, 1, C.t4);
		const bw = 6;
		const bx = sx + sl - bw - 1;
		const bh = 10;
		fill(g, bx, deck - bh, bw, bh, C.t4);
		fill(g, bx - 1, deck - bh, bw + 2, 1, C.t5);
		for (let y = deck - bh + 2; y < deck - 1; y += 3) for (let x = bx + 1; x < bx + bw - 1; x += 2) fill(g, x, y, 1, 1, rand() < 0.7 ? C.b4 : C.t2);
		fill(g, bx + 2, deck - bh - 3, 1, 3, C.t5);
		glints.push({ x: bx + 2, y: deck - bh - 4, w: 1, h: 1 });

		const cols = Math.max(1, Math.floor((bx - sx - 4) / BOX_W));
		// the trolley only runs along the boom, so the target column must sit under it
		const reachable = [...Array(cols).keys()].filter((i) => sx + 3 + i * BOX_W >= boomX0 + 1);
		const target = reachable.length ? reachable[Math.floor(rand() * reachable.length)]! : cols - 1;
		crane = { boomY, dockX: dockX + 2, dockY: hz - 2 - BOX_H, targetX: 0, targetY: 0, color: BOX_COLORS[Math.floor(rand() * BOX_COLORS.length)]! };
		for (let i = 0; i < cols; i++) {
			const x = sx + 3 + i * BOX_W;
			const h = 1 + Math.floor(rand() * 3);
			for (let k = 0; k < h; k++) drawBox(g, x, deck - (k + 1) * BOX_H, BOX_COLORS[Math.floor(rand() * BOX_COLORS.length)]!);
			if (i === target) crane = { ...crane, targetX: x, targetY: deck - (h + 1) * BOX_H };
		}
	};

	const frame = (now: number) => {
		if (!base) return;
		const t = (now - t0) / 1000;
		ctx.drawImage(base, 0, 0);
		for (const s of stars) {
			if (Math.sin(t * s.sp * 2 + s.ph) < -0.3) {
				ctx.fillStyle = C.black;
				ctx.fillRect(s.x, s.y, 1, 1);
			}
		}

		// moon reflection: broken dashes that drift with the swell
		for (let y = hz + 1; y < H; y += 2) {
			const depth = (y - hz) / (H - hz);
			const half = Math.round(moon.r * (0.5 + depth * 0.9));
			const shift = Math.round(Math.sin(t * 1.4 + y * 0.9) * 2);
			for (let x = -half; x <= half; x++) {
				if ((x + y + Math.floor(t * 3)) % 4 === 0) continue;
				ctx.fillStyle = Math.abs(x) < half / 3 ? C.b4 : depth > 0.6 ? C.b0 : C.b1;
				ctx.fillRect(moon.x + x + shift, y, 1, 1);
			}
		}
		// swell highlights across the water
		for (let y = hz + 2; y < H; y += 3) {
			const off = Math.floor(t * (2 + (y % 5))) % 13;
			for (let x = (y * 7 + off) % 13; x < W; x += 13) {
				ctx.fillStyle = C.n4;
				ctx.fillRect(x, y, 2, 1);
			}
		}

		// lighthouse: lamp pulses and the beam swings left and right every 3 s
		const side = Math.floor(t / 3) % 2 ? 1 : -1;
		const on = Math.floor(t * 4) % 4 !== 0;
		ctx.fillStyle = on ? C.white : C.b3;
		ctx.fillRect(lamp.x, lamp.y, 1, 1);
		if (on) {
			const len = Math.round(W * 0.06);
			for (let i = 2; i < len; i++) {
				const spread = Math.floor(i / 6);
				for (let k = -spread; k <= spread; k++) {
					if ((i + k) & 1 && i > len / 2) continue;
					ctx.fillStyle = i < len / 3 ? C.b4 : C.b1;
					ctx.fillRect(lamp.x + side * i, lamp.y + k, 1, 1);
				}
			}
		}

		for (const gl of glints) {
			ctx.fillStyle = Math.sin(t * 2.5 + gl.x) > 0.2 ? C.b3 : C.t3;
			ctx.fillRect(gl.x, gl.y, gl.w, gl.h);
		}

		// crane cycle (12 s): hook down to the dock, lift, travel, lower onto the ship, release, return
		const k = (t % 12) / 12;
		const top = crane.boomY + 2;
		const dockHook = crane.dockY;
		const shipHook = crane.targetY;
		const lerp = (a: number, b: number, u: number) => Math.round(a + (b - a) * Math.min(1, Math.max(0, u)));
		let tx = crane.dockX;
		let hy = top;
		let carrying = false;
		let placed = false;
		if (k < 0.12) hy = lerp(top, dockHook, k / 0.12);
		else if (k < 0.24) {
			hy = lerp(dockHook, top, (k - 0.12) / 0.12);
			carrying = true;
		} else if (k < 0.48) {
			tx = lerp(crane.dockX, crane.targetX, (k - 0.24) / 0.24);
			carrying = true;
		} else if (k < 0.62) {
			tx = crane.targetX;
			hy = lerp(top, shipHook, (k - 0.48) / 0.14);
			carrying = true;
		} else if (k < 0.74) {
			tx = crane.targetX;
			hy = lerp(shipHook, top, (k - 0.62) / 0.12);
			placed = true;
		} else {
			tx = lerp(crane.targetX, crane.dockX, (k - 0.74) / 0.26);
			placed = true;
		}
		const box = (x: number, y: number) => {
			ctx.fillStyle = crane.color;
			ctx.fillRect(x, y, BOX_W, BOX_H);
			ctx.fillStyle = C.t2;
			ctx.fillRect(x, y, 1, BOX_H);
			ctx.fillRect(x + 2, y + 1, 1, 1);
			ctx.fillRect(x + 4, y + 1, 1, 1);
		};
		if (!carrying && !placed) box(crane.dockX, crane.dockY);
		if (placed) box(crane.targetX, crane.targetY);
		ctx.fillStyle = C.t5;
		ctx.fillRect(tx + 1, crane.boomY + 1, 4, 1);
		ctx.fillStyle = C.t4;
		ctx.fillRect(tx + 3, crane.boomY + 2, 1, Math.max(0, hy - crane.boomY - 2));
		if (carrying) box(tx, hy);
		else {
			ctx.fillStyle = C.b3;
			ctx.fillRect(tx + 2, hy, 3, 1);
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
