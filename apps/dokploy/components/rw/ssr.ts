import { validateRequest } from "@skyline/server/lib/auth";
import { createServerSideHelpers } from "@trpc/react-query/server";
import type { GetServerSidePropsContext } from "next";
import superjson from "superjson";
import { appRouter } from "@/server/api/root";

export async function rwServerSideProps(ctx: GetServerSidePropsContext) {
	const { req, res } = ctx;
	const { user, session } = await validateRequest(req);
	if (!user) {
		return { redirect: { permanent: false, destination: "/" } };
	}
	const helpers = createServerSideHelpers({
		router: appRouter,
		ctx: {
			req: req as never,
			res: res as never,
			db: null as never,
			session: session as never,
			user: user as never,
		},
		transformer: superjson,
	});
	await helpers.user.get.prefetch();
	await helpers.organization.active.prefetch();
	return { props: { trpcState: helpers.dehydrate() } };
}
