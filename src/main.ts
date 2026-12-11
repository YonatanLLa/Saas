import { createContainer } from "./composition/container.js";
import { buildServer } from "./composition/server.js";
import { loadEnv } from "./config/env.js";

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const container = createContainer({ env });
  const { logger, database } = container;

  await database.connect();
  logger.info({ dbName: env.MONGODB_DB_NAME }, "Connected to MongoDB");

  const app = await buildServer(container);

  let isShuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info({ signal }, "Graceful shutdown initiated");
    try {
      await app.close();
      await database.disconnect();
      logger.info("Graceful shutdown completed");
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  await app.listen({ host: env.HOST, port: env.PORT });
  logger.info(
    { host: env.HOST, port: env.PORT, docsPath: "/docs" },
    `${env.APP_NAME} HTTP server listening`,
  );
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
