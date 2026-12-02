import {
	createWSClient,
	httpBatchLink,
	httpLink,
	splitLink,
	type TRPCLink,
	wsLink,
} from "@trpc/client";
import { createTRPCNext } from "@trpc/next";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import superjson from "superjson";
import type { AppRouter } from "@/server/api/root";

const getBaseUrl = () => {
	if (typeof window !== "undefined") return "";
	return `http://localhost:${process.env.PORT ?? 3000}`;
};

const getWsUrl = () => {
	if (typeof window === "undefined") return null;

	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const host = window.location.host;

	return `${protocol}${host}/drawer-logs`;
};

let wsClientSingleton: ReturnType<typeof createWSClient> | null = null;

const getOrCreateWSClient = () => {
	if (typeof window === "undefined") return null;

	if (!wsClientSingleton) {
		wsClientSingleton = createWSClient({
			url: getWsUrl()!,
			lazy: { enabled: true, closeMs: 3000 },
			retryDelayMs: () => 3000,
		});
	}

	return wsClientSingleton;
};

const wsClient = getOrCreateWSClient();

export type RecordedCall = { path: string; input: unknown };

let recording: RecordedCall[] | null = null;

/**
 * Runs fn without sending its mutations: they are returned in order, so a staged change can be
 * saved and replayed later. Queries still run. Mutation results resolve to undefined.
 */
export const recordMutations = async (fn: () => Promise<unknown>) => {
	const calls: RecordedCall[] = [];
	recording = calls;
	try {
		await fn();
		return calls;
	} finally {
		recording = null;
	}
};

const recordLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) => {
		if (recording && op.type === "mutation") {
			recording.push({ path: op.path, input: op.input });
			return observable((o) => {
				o.next({ result: { type: "data", data: undefined } } as never);
				o.complete();
			});
		}
		return next(op);
	};

const links =
	typeof window !== "undefined"
		? [
				recordLink,
				splitLink({
					condition: (op) => op.type === "subscription",
					true: wsLink({
						client: wsClient!,
						transformer: superjson,
					}),
					false: splitLink({
						condition: (op) =>
							op.input instanceof FormData || op.context.skipBatch === true,
						true: httpLink({
							url: `${getBaseUrl()}/api/trpc`,
							transformer: superjson,
						}),
						false: httpBatchLink({
							url: `${getBaseUrl()}/api/trpc`,
							transformer: superjson,
						}),
					}),
				}),
			]
		: [
				httpBatchLink({
					url: `${getBaseUrl()}/api/trpc`,
					transformer: superjson,
				}),
			];

export const api = createTRPCNext<AppRouter>({
	config() {
		return { links };
	},
	ssr: false,
	transformer: superjson,
});

export type RouterInputs = inferRouterInputs<AppRouter>;
export type RouterOutputs = inferRouterOutputs<AppRouter>;
