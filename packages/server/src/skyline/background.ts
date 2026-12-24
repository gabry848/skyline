import postgres from "postgres";
import { dbUrl } from "../db";

/** Runs `fn` now and every `ms`, skipping a turn while the previous one is still running. */
export const every = (ms: number, label: string, fn: () => Promise<unknown>) => {
	let running = false;
	const tick = async () => {
		if (running) return;
		running = true;
		try {
			await fn();
		} catch (error) {
			console.error(`${label} failed:`, error instanceof Error ? error.message : error);
		} finally {
			running = false;
		}
	};
	void tick();
	return setInterval(tick, ms);
};

/**
 * Calls `run` in only one process per database: the others keep retrying the advisory lock, so a
 * restarted or second instance takes over cleanly.
 */
export const runInOneProcess = async (lockKey: number, run: () => void) => {
	const lockClient = postgres(dbUrl, { max: 1, idle_timeout: 0 });
	const tryLock = async () => {
		const [row] = await lockClient`SELECT pg_try_advisory_lock(${lockKey}) AS locked`;
		return Boolean(row?.locked);
	};
	if (await tryLock()) return run();
	const retry = setInterval(async () => {
		try {
			if (await tryLock()) {
				clearInterval(retry);
				run();
			}
		} catch {}
	}, 60_000);
};
