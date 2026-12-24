import { isSecondaryInstance } from "@skyline/server/skyline/names";
import http from "node:http";
import {
	createDefaultMiddlewares,
	createDefaultServerTraefikConfig,
	createDefaultTraefikConfig,
	IS_CLOUD,
	initCancelDeployments,
	initCronJobs,
	initializeNetwork,
	initSchedules,
	initVolumeBackupsCronJobs,
	restoreInterruptedTraefik,
	sendDokployRestartNotifications,
	setupDirectories,
	startTraefikAfterFailedBoot,
} from "@skyline/server";
import { config } from "dotenv";
import next from "next";
import packageInfo from "../package.json";
import { initOnboardingEmailJobs } from "./utils/onboarding-emails";
import { WARMUP_HEADER, warmUpRoutes } from "./warmup";
import { setupDockerContainerLogsWebSocketServer } from "./wss/docker-container-logs";
import { setupDockerContainerTerminalWebSocketServer } from "./wss/docker-container-terminal";
import { setupDockerStatsMonitoringSocketServer } from "./wss/docker-stats";
import { setupDrawerLogsWebSocketServer } from "./wss/drawer-logs";
import { setupDeploymentLogsWebSocketServer } from "./wss/listen-deployment";
import { setupSandboxExecWebSocketServer } from "./wss/sandbox-exec";
import { setupTerminalWebSocketServer } from "./wss/terminal";

config({ path: ".env" });
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const dev = process.env.NODE_ENV !== "production";
/** The path of the Dockerfile HEALTHCHECK. */
const HEALTHCHECK_PATH = "/api/trpc/settings.health";
// A secondary instance (e.g. a preview of a new UI) shares the primary's database and Docker host:
// it must not run boot-time maintenance or cron jobs, or they would run twice and could cancel
// deployments the primary is running.
const PRIMARY = !isSecondaryInstance();

// Initialize critical directories and Traefik config BEFORE Next.js starts
// This prevents race conditions with the install script
if (process.env.NODE_ENV === "production" && !IS_CLOUD && PRIMARY) {
	setupDirectories();
	createDefaultTraefikConfig();
	createDefaultServerTraefikConfig();
	console.log("✅ initialization complete");
}

const app = next({ dev, turbopack: process.env.TURBOPACK === "1" });
const handle = app.getRequestHandler();
void app.prepare().then(async () => {
	try {
		console.log("Running DokployVersion: ", packageInfo.version);
		// Swarm sends traffic to a task only once its healthcheck passes, so holding the healthcheck
		// back until the route bundles are loaded keeps their slow first load away from real requests.
		let ready = dev;
		const server = http.createServer((req, res) => {
			if (!ready && req.url?.startsWith(HEALTHCHECK_PATH) && !req.headers[WARMUP_HEADER]) {
				res.writeHead(503, { "retry-after": "5" }).end("warming up");
				return;
			}
			handle(req, res);
		});

		// WEBSOCKET
		setupDrawerLogsWebSocketServer(server);
		setupDeploymentLogsWebSocketServer(server);
		setupDockerContainerLogsWebSocketServer(server);
		setupDockerContainerTerminalWebSocketServer(server);
		setupTerminalWebSocketServer(server);
		setupSandboxExecWebSocketServer(server);
		if (!IS_CLOUD) {
			setupDockerStatsMonitoringSocketServer(server);
		}

		server.listen(PORT, HOST);
		console.log(`Server Started on: http://${HOST}:${PORT}`);
		if (!ready) {
			void warmUpRoutes(PORT).finally(() => {
				ready = true;
			});
		}
		if (!IS_CLOUD && process.env.SKYLINE_METRICS !== "off") {
			const { startMetricsCollector } = await import("@skyline/server/skyline");
			startMetricsCollector().catch((error) => {
				console.error("Failed to start the metrics collector:", error);
			});
		}
		if (!IS_CLOUD && PRIMARY) {
			const { startCertificateWatcher } = await import("@skyline/server/skyline");
			startCertificateWatcher().catch((error) => {
				console.error("Failed to start the certificate watcher:", error);
			});
		}
		if (process.env.NODE_ENV === "production" && !IS_CLOUD && PRIMARY) {
			createDefaultMiddlewares();
			await initializeNetwork();
			await restoreInterruptedTraefik().catch((error) => {
				console.error("Failed to restore Traefik:", error);
			});
			await startTraefikAfterFailedBoot().catch((error) => {
				console.error("Failed to start Traefik:", error);
			});
			await initCronJobs();
			await initSchedules();
			await initCancelDeployments();
			const { keepStoppedComposesDown } = await import("@skyline/server/skyline");
			await keepStoppedComposesDown().catch((error) => {
				console.error("Failed to check the stopped compose services:", error);
			});
			await initVolumeBackupsCronJobs();
			await sendDokployRestartNotifications();
		}
		if (IS_CLOUD) {
			initOnboardingEmailJobs();
		}

		if (!IS_CLOUD) {
			console.log("Starting Deployment Worker");
			const { startDeploymentWorker } = await import("./queues/queueSetup");
			await startDeploymentWorker();
		}
	} catch (e) {
		console.error("Main Server Error", e);
	}
});
