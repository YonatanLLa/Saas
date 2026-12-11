import type { Db } from "mongodb";
import type { Migration, MigrationRunResult } from "./migration.types.js";
import { migrations as registeredMigrations } from "./registry.js";

const MIGRATIONS_COLLECTION = "_migrations";

interface MigrationRecord {
  readonly _id: string;
  readonly name: string;
  readonly appliedAt: Date;
}

export async function runMigrations(
  db: Db,
  migrationsList: readonly Migration[] = registeredMigrations,
): Promise<MigrationRunResult> {
  const migrationsCollection = db.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const existingRecords = await migrationsCollection.find({}, { projection: { _id: 1 } }).toArray();
  const appliedIds = new Set(existingRecords.map((record) => record._id));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of migrationsList) {
    if (appliedIds.has(migration.id)) {
      skipped.push(migration.id);
      continue;
    }

    await migration.up({ db });
    await migrationsCollection.insertOne({
      _id: migration.id,
      name: migration.name,
      appliedAt: new Date(),
    });
    applied.push(migration.id);
  }

  return { applied, skipped };
}
