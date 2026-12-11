import { MongoDBContainer, type StartedMongoDBContainer } from "@testcontainers/mongodb";
import { Decimal128 } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConcurrencyError } from "../../src/shared/domain/errors.js";
import { Money } from "../../src/shared/domain/money.js";
import { AlsTenantContext } from "../../src/shared/infrastructure/context/als-tenant-context.js";
import {
  documentToMoney,
  type MoneyDocument,
  moneyToDocument,
} from "../../src/shared/infrastructure/database/decimal128.mapper.js";
import { MongoDatabase } from "../../src/shared/infrastructure/database/mongo-client.js";
import { MongoUnitOfWork } from "../../src/shared/infrastructure/database/mongo-unit-of-work.js";
import {
  type TenantDocument,
  TenantScopedCollection,
} from "../../src/shared/infrastructure/database/tenant-scoped-collection.js";
import { UuidV7Generator } from "../../src/shared/infrastructure/id/uuid-v7.generator.js";
import { runMigrations } from "../../src/shared/infrastructure/migrations/migration-runner.js";

interface LedgerTestDoc extends TenantDocument {
  readonly _id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly amount: MoneyDocument;
  readonly version: number;
}

describe("MongoDB 8 Replica Set Multi-Tenant Integration", () => {
  let container: StartedMongoDBContainer;
  let database: MongoDatabase;
  let unitOfWork: MongoUnitOfWork;
  const tenantContext = new AlsTenantContext();
  const idGenerator = new UuidV7Generator();

  beforeAll(async () => {
    container = await new MongoDBContainer("mongo:8").start();
    const uri = `${container.getConnectionString()}?directConnection=true`;

    database = new MongoDatabase({
      uri,
      dbName: "erp_saas_integration",
    });
    await database.connect();
    unitOfWork = new MongoUnitOfWork(database);
  }, 120_000);

  afterAll(async () => {
    if (database) {
      await database.disconnect();
    }
    if (container) {
      await container.stop();
    }
  }, 60_000);

  it("verifies active Replica Set connectivity via MongoDatabase.checkHealth()", async () => {
    const status = await database.checkHealth();

    expect(status.ok).toBe(true);
    expect(status.connected).toBe(true);
    expect(status.isReplicaSet).toBe(true);
    expect(status.replicaSetName).toBeTruthy();
  });

  it("runs platform migrations idempotently and enforces tenantId $jsonSchema and indexes", async () => {
    const db = database.getDb();

    const firstRun = await runMigrations(db);
    expect(firstRun.applied).toContain("0001_init_platform_collections");
    expect(firstRun.skipped).toEqual([]);

    const secondRun = await runMigrations(db);
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toContain("0001_init_platform_collections");

    // $jsonSchema must reject documents missing tenantId
    await expect(
      db.collection<{ _id: string; [key: string]: unknown }>("outbox_events").insertOne({
        _id: idGenerator.generate(),
        eventType: "TestEvent",
        aggregateType: "Order",
        aggregateId: idGenerator.generate(),
        payload: {},
        status: "PENDING",
        retryCount: 0,
        maxRetries: 5,
        occurredAt: new Date(),
        availableAt: new Date(),
        createdAt: new Date(),
      }),
    ).rejects.toThrow();

    // Verify indexes on idempotency_keys (unique compound + TTL)
    const idempotencyIndexes = await db.collection("idempotency_keys").indexes();
    expect(
      idempotencyIndexes.some(
        (idx) =>
          idx.name === "uq_idempotency_tenant_key" &&
          idx.unique === true &&
          idx.key.tenantId === 1 &&
          idx.key.key === 1,
      ),
    ).toBe(true);
    expect(
      idempotencyIndexes.some(
        (idx) => idx.name === "ttl_idempotency_expires_at" && idx.expireAfterSeconds === 0,
      ),
    ).toBe(true);
  });

  it("enforces strict cross-tenant isolation across queries, mutations, and aggregations", async () => {
    const db = database.getDb();
    const rawCollection = db.collection<LedgerTestDoc>("integration_items");
    const scoped = new TenantScopedCollection<LedgerTestDoc>(rawCollection, tenantContext);

    const tenantA = idGenerator.generate();
    const tenantB = idGenerator.generate();
    const docAId = idGenerator.generate();
    const docBId = idGenerator.generate();

    await tenantContext.run({ tenantId: tenantA, requestId: "req-a-1" }, async () => {
      await scoped.insertOne({
        _id: docAId,
        code: "ITEM-A",
        amount: moneyToDocument(Money.fromDecimalString("150.2500", "USD")),
        version: 0,
      });
    });

    await tenantContext.run({ tenantId: tenantB, requestId: "req-b-1" }, async () => {
      await scoped.insertOne({
        _id: docBId,
        code: "ITEM-B",
        amount: moneyToDocument(Money.fromDecimalString("999.9900", "USD")),
        version: 0,
      });
    });

    await tenantContext.run({ tenantId: tenantA, requestId: "req-a-2" }, async () => {
      // Cannot read Tenant B by id, spoofed filter, or $or query
      expect(await scoped.findById(docBId)).toBeNull();
      expect(await scoped.findOne({ _id: docBId, tenantId: tenantB })).toBeNull();
      expect(await scoped.findMany({ $or: [{ code: "ITEM-A" }, { code: "ITEM-B" }] })).toHaveLength(
        1,
      );

      // Aggregate only sees Tenant A documents
      const agg = await scoped.aggregate<{ _id: null; count: number }>([
        { $group: { _id: null, count: { $sum: 1 } } },
      ]);
      expect(agg).toEqual([{ _id: null, count: 1 }]);

      // Cannot update or delete Tenant B documents
      const updateRes = await scoped.updateOne({ _id: docBId }, { $set: { code: "HACKED" } });
      expect(updateRes.matchedCount).toBe(0);

      const deleteRes = await scoped.deleteOne({ _id: docBId });
      expect(deleteRes.deletedCount).toBe(0);

      // Verify Money ↔ Decimal128 stored as BSON Decimal128
      const loadedA = await scoped.findById(docAId);
      expect(loadedA).not.toBeNull();
      expect(loadedA?.amount.amount).toBeInstanceOf(Decimal128);
      if (loadedA) {
        const restoredMoney = documentToMoney(loadedA.amount);
        expect(restoredMoney.equals(Money.fromDecimalString("150.25", "USD"))).toBe(true);
      }
    });

    // Verify Tenant B doc is untouched
    await tenantContext.run({ tenantId: tenantB, requestId: "req-b-2" }, async () => {
      const loadedB = await scoped.findById(docBId);
      expect(loadedB?.code).toBe("ITEM-B");
    });
  });

  it("commits and rolls back multi-document ACID transactions via MongoUnitOfWork", async () => {
    const db = database.getDb();
    await db.createCollection("tx_items");
    const scoped = new TenantScopedCollection<LedgerTestDoc>(
      db.collection<LedgerTestDoc>("tx_items"),
      tenantContext,
    );

    const tenantId = idGenerator.generate();
    const committedId = idGenerator.generate();
    const rolledBackId = idGenerator.generate();

    await tenantContext.run({ tenantId, requestId: "req-tx-1" }, async () => {
      await unitOfWork.withTransaction(async (session) => {
        await scoped.insertOne(
          {
            _id: committedId,
            code: "TX-COMMIT",
            amount: moneyToDocument(Money.fromDecimalString("50.00", "USD")),
            version: 0,
          },
          { session },
        );
      });

      expect(await scoped.findById(committedId)).not.toBeNull();

      await expect(
        unitOfWork.withTransaction(async (session) => {
          await scoped.insertOne(
            {
              _id: rolledBackId,
              code: "TX-ROLLBACK",
              amount: moneyToDocument(Money.fromDecimalString("75.00", "USD")),
              version: 0,
            },
            { session },
          );
          throw new Error("Simulated mid-transaction failure");
        }),
      ).rejects.toThrow("Simulated mid-transaction failure");

      expect(await scoped.findById(rolledBackId)).toBeNull();
    });
  });

  it("enforces optimistic concurrency control via updateOneWithVersion", async () => {
    const db = database.getDb();
    const scoped = new TenantScopedCollection<LedgerTestDoc>(
      db.collection<LedgerTestDoc>("concurrency_items"),
      tenantContext,
    );

    const tenantId = idGenerator.generate();
    const itemId = idGenerator.generate();

    await tenantContext.run({ tenantId, requestId: "req-occ-1" }, async () => {
      await scoped.insertOne({
        _id: itemId,
        code: "OCC-1",
        amount: moneyToDocument(Money.fromDecimalString("10.00", "USD")),
        version: 0,
      });

      await scoped.updateOneWithVersion(itemId, 0, { $set: { code: "OCC-2" } });

      const updated = await scoped.findById(itemId);
      expect(updated?.version).toBe(1);
      expect(updated?.code).toBe("OCC-2");

      // Stale version 0 must throw ConcurrencyError
      await expect(
        scoped.updateOneWithVersion(itemId, 0, { $set: { code: "STALE" } }),
      ).rejects.toThrow(ConcurrencyError);
    });
  });
});
