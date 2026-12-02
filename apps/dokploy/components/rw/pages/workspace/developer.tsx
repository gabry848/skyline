import { WsHead } from "./common";
import { GitProviders } from "./git-providers";
import { Registries } from "./registries";

export function DeveloperPage() {
	return (
		<main className="rwws-wsp rwws-root">
			<WsHead title="Developer" />
			<GitProviders />
			<Registries />
		</main>
	);
}
