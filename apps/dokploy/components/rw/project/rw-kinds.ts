import type { ComponentType } from "react";
import type { RwKind } from "@/lib/rw-features";
import type { TabProps } from "./tabs";
import { BucketCredentialsTab } from "./tabs/bucket-credentials";
import { BucketFilesTab } from "./tabs/bucket-files";
import { BucketSettingsTab } from "./tabs/bucket-settings";
import { SandboxConnectTab } from "./tabs/sandbox-connect";
import { SourceCodeTab } from "./tabs/source-code";

export { rwKindOf } from "@/lib/rw-features";

/* Panes for the services we build on compose/application primitives. Tabs not listed in
   RW_KIND_BODIES fall back to the shared TAB_BODIES of the underlying service type. */
export const RW_KIND_TABS: Record<RwKind, { key: string; label: string }[]> = {
	bucket: [
		{ key: "files", label: "Files" },
		{ key: "credentials", label: "Credentials" },
		{ key: "settings", label: "Settings" },
	],
	function: [
		{ key: "deployments", label: "Deployments" },
		{ key: "source", label: "Source Code" },
		{ key: "variables", label: "Variables" },
		{ key: "metrics", label: "Metrics" },
		{ key: "logs", label: "Logs" },
		{ key: "console", label: "Console" },
		{ key: "settings", label: "Settings" },
	],
	sandbox: [
		{ key: "deployments", label: "Deployments" },
		{ key: "connect", label: "Connect" },
		{ key: "variables", label: "Variables" },
		{ key: "metrics", label: "Metrics" },
		{ key: "logs", label: "Logs" },
		{ key: "console", label: "Console" },
		{ key: "settings", label: "Settings" },
	],
};

export const RW_KIND_BODIES: Record<RwKind, Record<string, ComponentType<TabProps>>> = {
	bucket: { files: BucketFilesTab, credentials: BucketCredentialsTab, settings: BucketSettingsTab },
	function: { source: SourceCodeTab },
	sandbox: { connect: SandboxConnectTab },
};
