import { loadEnv } from "../../../config/env.js";
import { MongoDatabase } from "../database/mongo-client.js";
import { createLogger } from "../observability/logger.js";
import { runMigrations } from "./migration-runner.js";

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({
    level: env.LOG_LEVEL,
    appName: env.APP_NAME,
    appVersion: env.APP_VERSION,
    nodeEnv: env.NODE_ENV,
  });

  const database = new MongoDatabase({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
  });

  try {
    logger.info({ dbName: env.MONGODB_DB_NAME }, "Connecting to MongoDB to run migrations");
    await database.connect();

    const result = await runMigrations(database.getDb());
    logger.info(
      { applied: result.applied, skipped: result.skipped },
      "Database migrations completed",
    );
  } finally {
    await database.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
