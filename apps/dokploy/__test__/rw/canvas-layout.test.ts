import { describe, expect, it } from "vitest";
import { CARD_H, CARD_W, layoutCards, type Pos, VOL_H } from "@/components/rw/project/canvas-layout";

const overlaps = (a: Pos & { h: number }, b: Pos & { h: number }) =>
	a.x < b.x + CARD_W && a.x + CARD_W > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe("layoutCards", () => {
	it("keeps saved positions", () => {
		expect(layoutCards([{ key: "a", h: CARD_H }], { a: { x: 48, y: -96 } })).toEqual({ a: { x: 48, y: -96 } });
	});

	it("puts a new card next to a saved one in the first slot, not on top of it", () => {
		const out = layoutCards([{ key: "old", h: CARD_H }, { key: "new", h: CARD_H }], { old: { x: 0, y: 0 } });
		expect(out.new).toEqual({ x: 360, y: 0 });
	});

	it("never overlaps, also with tall cards and scattered saved ones", () => {
		const cards = [
			{ key: "s1", h: CARD_H },
			{ key: "s2", h: CARD_H + 2 * VOL_H },
			...Array.from({ length: 8 }, (_, i) => ({ key: `n${i}`, h: CARD_H + (i % 3) * VOL_H })),
		];
		const out = layoutCards(cards, { s1: { x: 360, y: 0 }, s2: { x: 20, y: 300 } });
		const boxes = cards.map((c) => ({ ...out[c.key]!, h: c.h }));
		for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!, boxes[j]!)).toBe(false);
	});

	it("lays out a fresh environment on the same 3-column grid as before", () => {
		const out = layoutCards(["a", "b", "c", "d"].map((key) => ({ key, h: CARD_H })), {});
		expect(Object.values(out)).toEqual([{ x: 0, y: 0 }, { x: 360, y: 0 }, { x: 720, y: 0 }, { x: 0, y: 312 }]);
	});
});
