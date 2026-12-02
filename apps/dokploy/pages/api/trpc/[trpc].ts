import { createNextApiHandler } from "@trpc/server/adapters/next";
import { appRouter } from "@/server/api/root";
import { createTRPCContext } from "@/server/api/trpc";

// export API handler (v11: body parsed by Content-Type automatically, no experimental_contentTypeHandlers)
export default createNextApiHandler({
	router: appRouter,
	createContext: createTRPCContext,
	onError: ({ path, error, req }) => {
		const cause = error.cause instanceof Error && error.cause.message !== error.message ? ` (${error.cause.message})` : "";
		const agent = String(req.headers["user-agent"] ?? "").slice(0, 40);
		console.error(`[trpc] ${path ?? "<no-path>"} ${error.code}: ${error.message}${cause} · ${agent}`);
	},
});

export const config = {
	api: {
		bodyParser: false,
		sizeLimit: "1gb",
	},
};
