import type { Db, Document } from "mongodb";
import type { Migration } from "../migration.types.js";

async function ensureCollectionWithSchema(
  db: Db,
  collectionName: string,
  jsonSchema: Document,
): Promise<void> {
  const existing = await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  const validator = { $jsonSchema: jsonSchema };

  if (existing.length === 0) {
    await db.createCollection(collectionName, {
      validator,
      validationLevel: "strict",
      validationAction: "error",
    });
    return;
  }

  await db.command({
    collMod: collectionName,
    validator,
    validationLevel: "strict",
    validationAction: "error",
  });
}

export const initPlatformCollectionsMigration: Migration = {
  id: "0001_init_platform_collections",
  name: "Initialize platform outbox_events and idempotency_keys collections with tenantId $jsonSchema and indexes",
  async up({ db }) {
    await ensureCollectionWithSchema(db, "outbox_events", {
      bsonType: "object",
      required: [
        "_id",
        "tenantId",
        "eventType",
        "aggregateType",
        "aggregateId",
        "payload",
        "status",
        "retryCount",
        "maxRetries",
        "occurredAt",
        "availableAt",
        "createdAt",
      ],
      properties: {
        _id: { bsonType: "string", minLength: 1 },
        tenantId: { bsonType: "string", minLength: 1 },
        eventType: { bsonType: "string", minLength: 1 },
        aggregateType: { bsonType: "string", minLength: 1 },
        aggregateId: { bsonType: "string", minLength: 1 },
        schemaVersion: { bsonType: "int", minimum: 1 },
        payload: { bsonType: "object" },
        status: {
          bsonType: "string",
          enum: ["PENDING", "PROCESSING", "PROCESSED", "DEAD_LETTER"],
        },
        retryCount: { bsonType: "int", minimum: 0 },
        maxRetries: { bsonType: "int", minimum: 0 },
        occurredAt: { bsonType: "date" },
        availableAt: { bsonType: "date" },
        processedAt: { bsonType: ["date", "null"] },
        lastError: { bsonType: ["string", "null"] },
        createdAt: { bsonType: "date" },
      },
    });

    const outboxCollection = db.collection("outbox_events");
    await outboxCollection.createIndexes([
      {
        key: { tenantId: 1, status: 1, availableAt: 1 },
        name: "idx_outbox_tenant_status_available",
      },
      {
        key: { tenantId: 1, aggregateType: 1, aggregateId: 1 },
        name: "idx_outbox_tenant_aggregate",
      },
      {
        key: { tenantId: 1, occurredAt: -1 },
        name: "idx_outbox_tenant_occurred",
      },
    ]);

    await ensureCollectionWithSchema(db, "idempotency_keys", {
      bsonType: "object",
      required: ["_id", "tenantId", "key", "requestHash", "status", "createdAt", "expiresAt"],
      properties: {
        _id: { bsonType: "string", minLength: 1 },
        tenantId: { bsonType: "string", minLength: 1 },
        key: { bsonType: "string", minLength: 1 },
        requestHash: { bsonType: "string", minLength: 1 },
        status: {
          bsonType: "string",
          enum: ["IN_PROGRESS", "COMPLETED", "FAILED"],
        },
        responseStatusCode: { bsonType: ["int", "null"] },
        responseBody: { bsonType: ["object", "array", "string", "null"] },
        createdAt: { bsonType: "date" },
        expiresAt: { bsonType: "date" },
      },
    });

    const idempotencyCollection = db.collection("idempotency_keys");
    await idempotencyCollection.createIndexes([
      {
        key: { tenantId: 1, key: 1 },
        name: "uq_idempotency_tenant_key",
        unique: true,
      },
      {
        key: { expiresAt: 1 },
        name: "ttl_idempotency_expires_at",
        expireAfterSeconds: 0,
      },
    ]);
  },
};
