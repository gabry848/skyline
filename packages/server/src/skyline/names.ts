/* Infrastructure names. The defaults are the ones Dokploy created on the VM, so an existing install
   keeps working; SKYLINE_* variables override them (DOKPLOY_* still read as a fallback). */

export const skylineEnv = (name: string) => process.env[`SKYLINE_${name}`] ?? process.env[`DOKPLOY_${name}`];

/** Swarm service that runs the dashboard. */
export const PANEL_SERVICE = process.env.SKYLINE_SERVICE_NAME || "dokploy";

/** Names the dashboard service may be referred to by (old installs and UI calls use "dokploy"). */
export const isPanelService = (name: string) => name === PANEL_SERVICE || name === "dokploy";

export const appsWildcardDomain = () => skylineEnv("APPS_WILDCARD_DOMAIN");
export const forkImage = () => skylineEnv("FORK_IMAGE");
export const isSecondaryInstance = () => skylineEnv("SECONDARY") === "true";
