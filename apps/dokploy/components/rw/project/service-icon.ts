import { toast } from "sonner";
import { api } from "@/utils/api";
import type { CanvasService } from "../lib";
import { useProject } from "./context";

const ICON_PX = 128;
const MAX_LENGTH = 256 * 1024;
const RASTER = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const ICON_ACCEPT = [...RASTER, "image/svg+xml", ".svg"].join(",");

const readDataUrl = (file: Blob) =>
	new Promise<string>((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(String(r.result));
		r.onerror = () => reject(r.error);
		r.readAsDataURL(file);
	});

/** SVGs are kept as they are; other images are scaled down to 128px so the canvas payload stays small. */
async function toIcon(file: File): Promise<string> {
	if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name)) {
		const url = (await readDataUrl(file)).replace(/^data:[^;,]*;/, "data:image/svg+xml;");
		if (url.length > MAX_LENGTH) throw new Error("SVG icons must be smaller than 190 KB.");
		return url;
	}
	if (!RASTER.includes(file.type)) throw new Error("Choose a PNG, JPEG, WebP, GIF or SVG image.");
	const bmp = await createImageBitmap(file);
	const scale = Math.min(1, ICON_PX / Math.max(bmp.width, bmp.height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(bmp.width * scale));
	canvas.height = Math.max(1, Math.round(bmp.height * scale));
	const g = canvas.getContext("2d");
	if (!g) throw new Error("This browser cannot resize images.");
	g.imageSmoothingQuality = "high";
	g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
	bmp.close();
	const url = canvas.toDataURL("image/png");
	if (url.length > MAX_LENGTH) throw new Error("The image is too large.");
	return url;
}

export function useServiceIcon() {
	const { refetch } = useProject();
	const mutation = api.rw.setServiceIcon.useMutation();

	const save = async (s: CanvasService, icon: string | null) => {
		await mutation.mutateAsync({ type: s.type, id: s.id, icon });
		refetch();
		toast.success(icon ? `Icon of ${s.name} updated` : `Icon of ${s.name} reset`);
	};

	const pick = (s: CanvasService) => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ICON_ACCEPT;
		input.hidden = true;
		// Attached to the page because Safari can drop a detached input before the user picks a file.
		document.body.append(input);
		input.addEventListener("cancel", () => input.remove());
		input.onchange = async () => {
			input.remove();
			const file = input.files?.[0];
			if (!file) return;
			try {
				await save(s, await toIcon(file));
			} catch (e) {
				toast.error("Could not set the icon", { description: e instanceof Error ? e.message : String(e) });
			}
		};
		input.click();
	};

	const reset = (s: CanvasService) =>
		save(s, null).catch((e) => toast.error("Could not reset the icon", { description: e instanceof Error ? e.message : String(e) }));

	return { pick, reset, busy: mutation.isPending };
}
