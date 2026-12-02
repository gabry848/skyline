import type { ComponentType } from "react";
import type { CanvasService } from "../../lib";
import { BackupsTab } from "./backups";
import { ConsoleTab } from "./console";
import { DatabaseTab } from "./database";
import { DeploymentsTab } from "./deployments";
import { LogsTab } from "./logs";
import { MetricsTab } from "./metrics";
import { SettingsTab } from "./settings";
import { VariablesTab } from "./variables";

export type TabProps = { service: CanvasService };

export const TAB_BODIES: Record<string, ComponentType<TabProps>> = {
	deployments: DeploymentsTab,
	variables: VariablesTab,
	metrics: MetricsTab,
	logs: LogsTab,
	console: ConsoleTab,
	settings: SettingsTab,
	database: DatabaseTab,
	backups: BackupsTab,
};
