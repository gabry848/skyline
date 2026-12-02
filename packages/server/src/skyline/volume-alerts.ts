import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import { mounts, notifications } from "../db/schema";
import { getDokployUrl } from "../services/admin";
import {
	escapeHtml,
	sendCustomNotification,
	sendDiscordNotification,
	sendEmailNotification,
	sendGotifyNotification,
	sendLarkNotification,
	sendMattermostNotification,
	sendNtfyNotification,
	sendPushoverNotification,
	sendResendNotification,
	sendSlackNotification,
	sendTeamsNotification,
	sendTelegramNotification,
} from "../utils/notifications/utils";
import { ensureSkylineSchema, entitySettings, metricRaw } from "./db";
import { getEntitySettings, setEntitySetting } from "./entity-settings";

/** Usage alert of one volume. Either threshold may be left out. */
export type VolumeAlert = {
	enabled: boolean;
	/** Alert when the volume holds more than this many GB (1024³ bytes, as the volume pane shows them). */
	maxGb?: number | null;
	/** Alert when the disk holding the volume is fuller than this percentage. */
	diskPercent?: number | null;
};

type Breach = "volume" | "disk";
type AlertState = Partial<Record<Breach, boolean>>;

const KEY = "volumeAlert";
const STATE_KEY = "volumeAlertState";
const GB = 1024 ** 3;

export const getVolumeAlert = async (mountId: string) =>
	(await getEntitySettings<VolumeAlert>("mount", [mountId], KEY))[mountId] ?? null;

export const setVolumeAlert = async (mountId: string, alert: VolumeAlert | null) => {
	await setEntitySetting("mount", mountId, KEY, alert);
	// A changed threshold starts clean, so crossing it again alerts at once.
	await setEntitySetting("mount", mountId, STATE_KEY, null);
};

/**
 * Which thresholds fire now. A threshold fires once when it is crossed and fires again only
 * after usage went back under it, so a full volume does not alert every ten minutes.
 */
export const evaluateVolumeAlert = (
	alert: VolumeAlert,
	prev: AlertState,
	usedBytes: number | undefined,
	disk: { used: number; total: number } | undefined,
) => {
	const over: AlertState = {
		volume: !!alert.maxGb && usedBytes !== undefined && usedBytes > alert.maxGb * GB,
		disk: !!alert.diskPercent && !!disk?.total && (disk.used / disk.total) * 100 > alert.diskPercent,
	};
	const fire = (["volume", "disk"] as const).filter((k) => over[k] && !prev[k]);
	const next: AlertState = { ...(over.volume && { volume: true }), ...(over.disk && { disk: true }) };
	return { fire, next, changed: !!prev.volume !== !!next.volume || !!prev.disk !== !!next.disk };
};

const fmt = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

type AlertMessage = { title: string; message: string; fields: [string, string][]; link?: string };

/** Sends to the workspace channels that have "Server Threshold" alerts on. */
export const sendUsageAlert = async (organizationId: string, m: AlertMessage, extra: Record<string, unknown> = {}) => {
	const list = await db.query.notifications.findMany({
		where: and(eq(notifications.serverThreshold, true), eq(notifications.organizationId, organizationId)),
		with: {
			email: true,
			discord: true,
			telegram: true,
			slack: true,
			resend: true,
			gotify: true,
			ntfy: true,
			mattermost: true,
			custom: true,
			lark: true,
			pushover: true,
			teams: true,
		},
	});
	const text = [m.message, ...m.fields.map(([k, v]) => `${k}: ${v}`), ...(m.link ? [m.link] : [])].join("\n");
	const html = `<h2>${escapeHtml(m.title)}</h2><p>${escapeHtml(m.message)}</p><ul>${m.fields
		.map(([k, v]) => `<li><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</li>`)
		.join("")}</ul>${m.link ? `<p><a href="${escapeHtml(m.link)}">Open in Skyline</a></p>` : ""}`;
	for (const n of list) {
		try {
			if (n.email) await sendEmailNotification(n.email, m.title, html);
			if (n.resend) await sendResendNotification(n.resend, m.title, html);
			if (n.discord)
				await sendDiscordNotification(n.discord, {
					title: `⚠️ ${m.title}`,
					description: m.message,
					color: 0xff0000,
					fields: m.fields.map(([name, value]) => ({ name, value, inline: true })),
					...(m.link && { url: m.link }),
					timestamp: new Date().toISOString(),
					footer: { text: "Skyline usage alert" },
				});
			if (n.slack)
				await sendSlackNotification(n.slack, {
					channel: n.slack.channel,
					attachments: [
						{
							color: "#FF0000",
							pretext: `:warning: *${m.title}*`,
							text: m.message,
							fields: m.fields.map(([title, value]) => ({ title, value, short: true })),
							...(m.link && { title_link: m.link, title: "Open in Skyline" }),
						},
					],
				});
			if (n.telegram)
				await sendTelegramNotification(
					n.telegram,
					`<b>⚠️ ${escapeHtml(m.title)}</b>\n${escapeHtml(m.message)}\n${m.fields.map(([k, v]) => `<b>${escapeHtml(k)}:</b> ${escapeHtml(v)}`).join("\n")}`,
					m.link ? [[{ text: "Open in Skyline", url: m.link }]] : undefined,
				);
			if (n.gotify) await sendGotifyNotification(n.gotify, m.title, text);
			if (n.ntfy) await sendNtfyNotification(n.ntfy, m.title, "warning", m.link ? `view, Open in Skyline, ${m.link}, clear=true` : "", text);
			if (n.mattermost)
				await sendMattermostNotification(n.mattermost, {
					text: `**⚠️ ${m.title}**\n\n${text}`,
					channel: n.mattermost.channel,
					username: n.mattermost.username || "Skyline",
				});
			if (n.custom)
				await sendCustomNotification(n.custom, {
					title: m.title,
					message: m.message,
					...Object.fromEntries(m.fields),
					link: m.link,
					timestamp: new Date().toISOString(),
					status: "alert",
					...extra,
				});
			if (n.lark) await sendLarkNotification(n.lark, { msg_type: "text", content: { text: `⚠️ ${m.title}\n${text}` } });
			if (n.pushover) await sendPushoverNotification(n.pushover, m.title, text);
			if (n.teams)
				await sendTeamsNotification(n.teams, {
					title: `⚠️ ${m.title}`,
					facts: [{ name: "Message", value: m.message }, ...m.fields.map(([name, value]) => ({ name, value }))],
					...(m.link && { potentialAction: { type: "Action.OpenUrl" as const, title: "Open in Skyline", url: m.link } }),
				});
		} catch (error) {
			console.error(`[skyline-alerts] ${n.name} failed:`, error instanceof Error ? error.message : error);
		}
	}
};

const serviceOf = {
	columns: { serverId: true, appName: true, name: true },
	with: { environment: { columns: { environmentId: true, name: true, projectId: true }, with: { project: { columns: { name: true, organizationId: true } } } } },
} as const;

const loadMount = (mountId: string) =>
	db.query.mounts.findFirst({
		where: eq(mounts.mountId, mountId),
		columns: { mountId: true, type: true, volumeName: true },
		with: {
			application: serviceOf,
			compose: serviceOf,
			postgres: serviceOf,
			mysql: serviceOf,
			mariadb: serviceOf,
			mongo: serviceOf,
			redis: serviceOf,
			libsql: serviceOf,
		},
	});

/**
 * Checks the volume alerts of the local server against the sizes the metrics collector just
 * sampled. Volumes on remote servers are not sampled, so their alerts never fire.
 */
export const checkVolumeAlerts = async (sizes: Map<string, number>, serverId: string, hostScope: string) => {
	await ensureSkylineSchema();
	const rows = await db
		.select()
		.from(entitySettings)
		.where(and(eq(entitySettings.entityType, "mount"), eq(entitySettings.key, KEY)));
	const active = rows.filter((r) => (r.value as VolumeAlert | null)?.enabled);
	if (!active.length) return;
	const [host] = await db
		.select({ used: metricRaw.diskUsed, total: metricRaw.diskTotal })
		.from(metricRaw)
		.where(and(eq(metricRaw.serverId, serverId), eq(metricRaw.scope, hostScope)))
		.orderBy(desc(metricRaw.ts))
		.limit(1);
	const disk = host?.used && host.total ? { used: host.used, total: host.total } : undefined;
	const states = await getEntitySettings<AlertState>("mount", active.map((r) => r.entityId), STATE_KEY);
	for (const row of active) {
		const mountId = row.entityId;
		const m = await loadMount(mountId);
		const svc = m && [m.application, m.compose, m.postgres, m.mysql, m.mariadb, m.mongo, m.redis, m.libsql].find(Boolean);
		if (!m?.volumeName || !svc || svc.serverId) continue;
		const used = sizes.get(m.volumeName) ?? sizes.get(`${svc.appName}_${m.volumeName}`);
		const alert = row.value as VolumeAlert;
		const { fire, next, changed } = evaluateVolumeAlert(alert, states[mountId] ?? {}, used, disk);
		if (changed) await setEntitySetting("mount", mountId, STATE_KEY, Object.keys(next).length ? next : null);
		if (!fire.length) continue;
		const env = svc.environment;
		const link = `${await getDokployUrl()}/project/${env.projectId}/volume/${mountId}?environmentId=${env.environmentId}`;
		const fields: [string, string][] = [
			["Volume", m.volumeName],
			["Service", `${svc.name} · ${env.project.name} / ${env.name}`],
		];
		if (used !== undefined) fields.push(["Volume size", `${fmt(used)}${alert.maxGb ? ` (alert above ${alert.maxGb} GB)` : ""}`]);
		if (disk) fields.push(["Disk", `${((disk.used / disk.total) * 100).toFixed(0)}% full, ${fmt(disk.total - disk.used)} free${alert.diskPercent ? ` (alert above ${alert.diskPercent}%)` : ""}`]);
		const what = fire.includes("volume") ? `${m.volumeName} is larger than ${alert.maxGb} GB` : `The disk holding ${m.volumeName} is more than ${alert.diskPercent}% full`;
		await sendUsageAlert(
			env.project.organizationId,
			{ title: `Volume alert: ${m.volumeName}`, message: fire.length > 1 ? `${what}, and its disk is more than ${alert.diskPercent}% full.` : `${what}.`, fields, link },
			{ alertType: "volume-usage", volumeName: m.volumeName, breaches: fire },
		);
	}
};
