import fs from "node:fs";

export const {
	DATABASE_URL,
	POSTGRES_PASSWORD_FILE,
	POSTGRES_USER = "skyline",
	POSTGRES_DB = "skyline",
	POSTGRES_HOST = "skyline-postgres",
	POSTGRES_PORT = "5432",
} = process.env;

/**
 * The production role is named `skyline`, like the schema that holds Skyline's own tables, so the
 * default search_path ("$user", public) would put Drizzle's unqualified CREATE TABLEs there while
 * their foreign keys point at public. Skyline's tables are always schema-qualified.
 */
export const connection = { search_path: "public" };

export function readSecret(path: string): string {
	try {
		return fs.readFileSync(path, "utf8").trim();
	} catch {
		throw new Error(`Cannot read secret at ${path}`);
	}
}
export let dbUrl: string;
if (DATABASE_URL) {
	// Compatibilidad legacy / overrides
	dbUrl = DATABASE_URL;
} else if (POSTGRES_PASSWORD_FILE) {
	const password = readSecret(POSTGRES_PASSWORD_FILE);
	dbUrl = `postgres://${POSTGRES_USER}:${encodeURIComponent(
		password,
	)}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`;
} else {
	if (process.env.NODE_ENV !== "test") {
		console.warn(`
		⚠️  [DEPRECATED DATABASE CONFIG]
		You are using the legacy hardcoded database credentials.
		This mode WILL BE REMOVED in a future release.
		
		Please migrate to Docker Secrets using POSTGRES_PASSWORD_FILE;
		scripts/install-server.sh creates one (skyline_postgres_password).
		`);
	}

	if (process.env.NODE_ENV === "production") {
		dbUrl =
			`postgres://${POSTGRES_USER}:amukds4wi9001583845717ad2@${POSTGRES_HOST}:5432/${POSTGRES_DB}`;
	} else {
		dbUrl =
			`postgres://${POSTGRES_USER}:amukds4wi9001583845717ad2@localhost:5432/${POSTGRES_DB}`;
	}
}
