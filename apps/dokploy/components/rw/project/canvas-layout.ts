export const CARD_W = 288;
export const CARD_H = 144;
export const VOL_H = 72;
// Cards and volume rows are whole multiples of the grid, so a snapped card lines up on every side.
export const GRID = 24;
export type Pos = { x: number; y: number };

const snap = (v: number) => Math.round(v / GRID) * GRID;
export const snapPos = (p: Pos): Pos => ({ x: snap(p.x), y: snap(p.y) });

const COL_W = 15 * GRID;
const ROW_H = 13 * GRID;
const COLS = 3;

/**
 * Saved positions win; every other card takes the first slot of the 3-column grid
 * that overlaps neither a saved card nor one placed before it.
 */
export function layoutCards(cards: { key: string; h: number }[], saved: Record<string, Pos>): Record<string, Pos> {
	const out: Record<string, Pos> = {};
	const boxes: { x: number; y: number; h: number }[] = [];
	for (const c of cards) {
		const p = saved[c.key];
		if (!p) continue;
		out[c.key] = snapPos(p);
		boxes.push({ ...out[c.key]!, h: c.h });
	}
	const free = (q: Pos, h: number) =>
		!boxes.some((b) => q.x < b.x + CARD_W + GRID && q.x + CARD_W + GRID > b.x && q.y < b.y + b.h + GRID && q.y + h + GRID > b.y);
	let slot = 0;
	for (const c of cards) {
		if (out[c.key]) continue;
		let q: Pos;
		do {
			q = { x: (slot % COLS) * COL_W, y: Math.floor(slot / COLS) * ROW_H };
			slot++;
		} while (!free(q, c.h));
		out[c.key] = q;
		boxes.push({ ...q, h: c.h });
	}
	return out;
}
