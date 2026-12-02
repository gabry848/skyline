import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";

interface Props {
	className?: string;
	logoUrl?: string;
	logoLightUrl?: string;
}

export const Logo = ({
	className = "size-14",
	logoUrl,
	logoLightUrl,
}: Props) => {
	const { resolvedTheme } = useTheme();
	const effectiveUrl =
		resolvedTheme === "light" && logoLightUrl ? logoLightUrl : logoUrl;

	if (effectiveUrl) {
		return (
			<img
				src={effectiveUrl}
				alt="Organization Logo"
				className={cn(className, "object-contain rounded-sm")}
			/>
		);
	}

	const cells: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 1], [2, 3], [3, 0]];
	return (
		<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" className={cn(className, "text-foreground")} aria-label="Skyline">
			{cells.map(([row, col]) => (
				<rect
					key={`${row}-${col}`}
					x={0.5 + col * 6.25}
					y={0.5 + row * 6.25}
					width={5.25}
					height={5.25}
					rx={1.25}
					fill={row === 0 && col === 3 ? "#2B7FFF" : "currentColor"}
				/>
			))}
		</svg>
	);
};
