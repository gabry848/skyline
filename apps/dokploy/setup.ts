import { exit } from "node:process";
import { setupDirectories } from "@skyline/server/setup/config-paths";
import { initializePostgres } from "@skyline/server/setup/postgres-setup";
import {
	initializeNetwork,
	initializeSwarm,
} from "@skyline/server/setup/setup";
import {
	createDefaultMiddlewares,
	createDefaultServerTraefikConfig,
	createDefaultTraefikConfig,
	initializeStandaloneTraefik,
} from "@skyline/server/setup/traefik-setup";

(async () => {
	try {
		setupDirectories();
		createDefaultMiddlewares();
		await initializeSwarm();
		await initializeNetwork();
		createDefaultTraefikConfig();
		createDefaultServerTraefikConfig();
		await initializeStandaloneTraefik();
		await initializePostgres();
		console.log("Skyline setup completed");
		exit(0);
	} catch (e) {
		console.error("Error in dokploy setup", e);
	}
})();
