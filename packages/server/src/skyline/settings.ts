import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { ensureSkylineSchema, skylineSettings } from "./db";

export const MAX_RETENTION_DAYS = 30;

export interface RetentionSettings {
	metricsDays: number;
	logsDays: number;
}

const DEFAULTS: RetentionSettings = { metricsDays: 30, logsDays: 30 };
const KEY = "retention";

const clampDays = (n: unknown, fallback: number) => {
	const v = Math.round(Number(n));
	return Number.isFinite(v) ? Math.min(MAX_RETENTION_DAYS, Math.max(1, v)) : fallback;
};

export const getRetentionSettings = async (): Promise<RetentionSettings> => {
	await ensureSkylineSchema();
	const [row] = await db
		.select()
		.from(skylineSettings)
		.where(eq(skylineSettings.key, KEY));
	const v = (row?.value ?? {}) as Partial<RetentionSettings>;
	return {
		metricsDays: clampDays(v.metricsDays, DEFAULTS.metricsDays),
		logsDays: clampDays(v.logsDays, DEFAULTS.logsDays),
	};
};

export const setRetentionSettings = async (input: Partial<RetentionSettings>) => {
	const current = await getRetentionSettings();
	const next: RetentionSettings = {
		metricsDays: clampDays(input.metricsDays ?? current.metricsDays, current.metricsDays),
		logsDays: clampDays(input.logsDays ?? current.logsDays, current.logsDays),
	};
	await db
		.insert(skylineSettings)
		.values({ key: KEY, value: next })
		.onConflictDoUpdate({
			target: skylineSettings.key,
			set: { value: next, updatedAt: sql`now()` },
		});
	return next;
};
