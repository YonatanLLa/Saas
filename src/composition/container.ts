import type { Logger } from "pino";
import type { EnvConfig } from "../config/env.js";
import type { DatabaseHealthPort } from "../shared/application/health.js";
import type { TenantContextPort } from "../shared/application/tenant-context.js";
import type { UnitOfWorkPort } from "../shared/application/unit-of-work.js";
import type { Clock } from "../shared/domain/clock.js";
import type { IdGenerator } from "../shared/domain/id.js";
import { SystemClock } from "../shared/infrastructure/clock/system-clock.js";
import { AlsTenantContext } from "../shared/infrastructure/context/als-tenant-context.js";
import { MongoDatabase } from "../shared/infrastructure/database/mongo-client.js";
import { MongoUnitOfWork } from "../shared/infrastructure/database/mongo-unit-of-work.js";
import { UuidV7Generator } from "../shared/infrastructure/id/uuid-v7.generator.js";
import { createLogger } from "../shared/infrastructure/observability/logger.js";

export interface AppContainer {
  readonly env: EnvConfig;
  readonly logger: Logger;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly tenantContext: TenantContextPort;
  readonly database: MongoDatabase;
  readonly databaseHealth: DatabaseHealthPort;
  readonly unitOfWork: UnitOfWorkPort;
}

export interface CreateContainerOptions {
  readonly env: EnvConfig;
  readonly logger?: Logger | undefined;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
  readonly tenantContext?: TenantContextPort | undefined;
  readonly database?: MongoDatabase | undefined;
  readonly databaseHealth?: DatabaseHealthPort | undefined;
  readonly unitOfWork?: UnitOfWorkPort | undefined;
}

export function createContainer(options: CreateContainerOptions): AppContainer {
  const { env } = options;
  const tenantContext = options.tenantContext ?? new AlsTenantContext();
  const clock = options.clock ?? new SystemClock();
  const idGenerator = options.idGenerator ?? new UuidV7Generator();
  const logger =
    options.logger ??
    createLogger({
      level: env.LOG_LEVEL,
      appName: env.APP_NAME,
      appVersion: env.APP_VERSION,
      nodeEnv: env.NODE_ENV,
      tenantContext,
    });

  const database =
    options.database ??
    new MongoDatabase({
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB_NAME,
    });

  const databaseHealth = options.databaseHealth ?? database;
  const unitOfWork = options.unitOfWork ?? new MongoUnitOfWork(database);

  return {
    env,
    logger,
    clock,
    idGenerator,
    tenantContext,
    database,
    databaseHealth,
    unitOfWork,
  };
}
