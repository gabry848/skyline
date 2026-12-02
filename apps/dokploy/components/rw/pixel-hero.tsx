import { type ReactNode, useEffect, useRef } from "react";
import { pixelArt } from "./pixel-art";
import { pixelDunes } from "./pixel-dunes";

/* Pixel-art scene framed at the top of a dialog, with tiles (logos) centred on it. */
export function PixelHero({ seed, rocket = false, scene = "city", children }: { seed: number; rocket?: boolean; scene?: "city" | "dunes"; children: ReactNode }) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		if (!ref.current) return;
		return scene === "dunes" ? pixelDunes(ref.current, { px: 3, seed }) : pixelArt(ref.current, { px: 3, horizon: 0.9, seed, rocket });
	}, [seed, rocket, scene]);
	return (
		<div className="rwsp-hero" aria-hidden="true">
			<canvas ref={ref} />
			<div className="rwsp-hero-link">{children}</div>
		</div>
	);
}
