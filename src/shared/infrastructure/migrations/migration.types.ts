import type { Db } from "mongodb";

export interface MigrationContext {
  readonly db: Db;
}

export interface Migration {
  readonly id: string;
  readonly name: string;
  up(ctx: MigrationContext): Promise<void>;
}

export interface MigrationRunResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}
