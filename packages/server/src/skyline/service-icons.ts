import { getEntitySettings, setEntitySetting } from "./entity-settings";

/** Icons the user uploads for a service, shown on the canvas instead of the one Skyline picks. */
const KEY = "icon";

/** The canvas loads every icon of an environment in one response, so uploads are kept small. */
export const SERVICE_ICON_MAX = 256 * 1024;

const DATA_URL = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

export const isServiceIcon = (value: string) => value.length <= SERVICE_ICON_MAX && DATA_URL.test(value);

const keyOf = (type: string, id: string) => `${type}:${id}`;

export const getServiceIcons = async (services: { type: string; id: string }[]): Promise<Record<string, string>> =>
	getEntitySettings<string>(
		"service",
		services.map((s) => keyOf(s.type, s.id)),
		KEY,
	);

export const setServiceIcon = (type: string, id: string, icon: string | null) =>
	setEntitySetting("service", keyOf(type, id), KEY, icon);
