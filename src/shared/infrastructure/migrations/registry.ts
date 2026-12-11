import { initPlatformCollectionsMigration } from "./definitions/0001_init_platform_collections.js";
import type { Migration } from "./migration.types.js";

export const migrations: readonly Migration[] = [initPlatformCollectionsMigration];
