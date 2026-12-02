import { connection, dbUrl } from "@skyline/server/db";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const sql = postgres(dbUrl, { max: 1, connection });
const db = drizzle(sql);

await migrate(db, { migrationsFolder: "drizzle" })
	.then(() => {
		console.log("Migration complete");
	})
	.catch((error) => {
		console.log("Migration failed", error);
		// The image starts the server only after a successful migration, so a failed one makes the
		// new task fail and Swarm keeps the previous version instead of serving a half-migrated schema.
		process.exitCode = 1;
	})
	.finally(() => {
		sql.end();
	});
