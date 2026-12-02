import { exit } from "node:process";
import { setupDirectories } from "@skyline/server/setup/config-paths";
import { initializeNetwork, initializeSwarm } from "@skyline/server/setup/setup";
import {
	createDefaultMiddlewares,
	createDefaultServerTraefikConfig,
	createDefaultTraefikConfig,
	initializeStandaloneTraefik,
} from "@skyline/server/setup/traefik-setup";

// Same as setup.ts minus initializePostgres: the local dev database runs in its own container
// (dokploy-railway-pg on 127.0.0.1:5433) because 5432 is taken by another project on this machine.
(async () => {
	try {
		setupDirectories();
		createDefaultMiddlewares();
		await initializeSwarm();
		await initializeNetwork();
		createDefaultTraefikConfig();
		createDefaultServerTraefikConfig();
		await initializeStandaloneTraefik();
		console.log("rw dev setup completed");
		exit(0);
	} catch (e) {
		console.error("rw dev setup failed", e);
		exit(1);
	}
})();
