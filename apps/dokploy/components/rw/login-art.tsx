import { useEffect, useRef } from "react";
import { pixelArt } from "./pixel-art";

export const PRODUCT_BRAND = process.env.NEXT_PUBLIC_PRODUCT_NAME;

/* Pixel skyline behind the sign-in panel when the instance is branded (NEXT_PUBLIC_PRODUCT_NAME). */
export function LoginArt() {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => (ref.current ? pixelArt(ref.current, { px: 4, horizon: 0.82, seed: 31 }) : undefined), []);
	return <canvas ref={ref} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", imageRendering: "pixelated", background: "#000" }} />;
}
