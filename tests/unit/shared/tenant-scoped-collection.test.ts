import type { Collection, Document } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  ConcurrencyError,
  ForbiddenError,
  TenantContextMissingError,
  ValidationError,
} from "../../../src/shared/domain/errors.js";
import { AlsTenantContext } from "../../../src/shared/infrastructure/context/als-tenant-context.js";
import {
  type TenantDocument,
  TenantScopedCollection,
} from "../../../src/shared/infrastructure/database/tenant-scoped-collection.js";

interface TestDoc extends TenantDocument {
  readonly _id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly status: string;
  readonly version: number;
}

function createMockCollection() {
  const toArrayFind = vi.fn().mockResolvedValue([]);
  const toArrayAgg = vi.fn().mockResolvedValue([]);

  const mock = {
    collectionName: "test_items",
    findOne: vi.fn().mockResolvedValue(null),
    find: vi.fn().mockReturnValue({ toArray: toArrayFind }),
    countDocuments: vi.fn().mockResolvedValue(0),
    insertOne: vi.fn().mockResolvedValue({ acknowledged: true, insertedId: "id-1" }),
    updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    deleteOne: vi.fn().mockResolvedValue({ deletedCount: 1 }),
    aggregate: vi.fn().mockReturnValue({ toArray: toArrayAgg }),
  };

  return {
    collection: mock as unknown as Collection<TestDoc>,
    spies: mock,
    toArrayFind,
    toArrayAgg,
  };
}

describe("TenantScopedCollection", () => {
  it("throws TenantContextMissingError on every operation when no TenantContext is active", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await expect(scoped.findById("doc-1")).rejects.toThrow(TenantContextMissingError);
    await expect(scoped.findOne({ name: "x" })).rejects.toThrow(TenantContextMissingError);
    await expect(scoped.findMany()).rejects.toThrow(TenantContextMissingError);
    await expect(scoped.count()).rejects.toThrow(TenantContextMissingError);
    await expect(
      scoped.insertOne({ _id: "doc-1", name: "Item", status: "ACTIVE", version: 0 }),
    ).rejects.toThrow(TenantContextMissingError);
    await expect(scoped.updateOne({ _id: "doc-1" }, { $set: { name: "B" } })).rejects.toThrow(
      TenantContextMissingError,
    );
    await expect(scoped.updateOneWithVersion("doc-1", 0, { $set: { name: "B" } })).rejects.toThrow(
      TenantContextMissingError,
    );
    await expect(scoped.deleteOne({ _id: "doc-1" })).rejects.toThrow(TenantContextMissingError);
    await expect(scoped.aggregate([{ $count: "total" }])).rejects.toThrow(
      TenantContextMissingError,
    );
  });

  it("defends against $or bypasses and spoofed tenantId filters via top-level $and scoping", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection, spies } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await tenantContext.run({ tenantId: "tenant-a", requestId: "req-1" }, async () => {
      await scoped.findOne({ tenantId: "tenant-b", name: "secret" });
      expect(spies.findOne).toHaveBeenCalledWith(
        {
          $and: [{ tenantId: "tenant-a" }, { tenantId: "tenant-b", name: "secret" }],
        },
        {},
      );

      await scoped.findMany({ $or: [{ status: "ACTIVE" }, { tenantId: "tenant-b" }] });
      expect(spies.find).toHaveBeenCalledWith(
        {
          $and: [
            { tenantId: "tenant-a" },
            { $or: [{ status: "ACTIVE" }, { tenantId: "tenant-b" }] },
          ],
        },
        {},
      );

      await scoped.count();
      expect(spies.countDocuments).toHaveBeenCalledWith({ tenantId: "tenant-a" }, undefined);

      await expect(
        scoped.findMany({ $where: "this.tenantId !== 'tenant-a'" } as Document),
      ).rejects.toThrow(ForbiddenError);
    });
  });

  it("injects active tenantId on insertOne and rejects mismatched tenantId", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection, spies } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await tenantContext.run({ tenantId: "tenant-a", requestId: "req-1" }, async () => {
      const inserted = await scoped.insertOne({
        _id: "doc-1",
        name: "Widget",
        status: "ACTIVE",
        version: 0,
      });

      expect(inserted.tenantId).toBe("tenant-a");
      expect(spies.insertOne).toHaveBeenCalledWith(
        { _id: "doc-1", name: "Widget", status: "ACTIVE", version: 0, tenantId: "tenant-a" },
        undefined,
      );

      await expect(
        scoped.insertOne({
          _id: "doc-2",
          tenantId: "tenant-b",
          name: "Spoofed",
          status: "ACTIVE",
          version: 0,
        }),
      ).rejects.toThrow(ForbiddenError);
    });
  });

  it("forbids mutating tenantId via $set, $unset, or $rename", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection, spies } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await tenantContext.run({ tenantId: "tenant-a", requestId: "req-1" }, async () => {
      await expect(
        scoped.updateOne({ _id: "doc-1" }, { $set: { tenantId: "tenant-b" } }),
      ).rejects.toThrow(ForbiddenError);

      await expect(
        scoped.updateOne({ _id: "doc-1" }, { $unset: { tenantId: "" } }),
      ).rejects.toThrow(ForbiddenError);

      await expect(
        scoped.updateOne({ _id: "doc-1" }, { $rename: { name: "tenantId" } }),
      ).rejects.toThrow(ForbiddenError);

      expect(spies.updateOne).not.toHaveBeenCalled();
    });
  });

  it("prepends $match: { tenantId } to aggregate and rejects unsafe cross-collection stages", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection, spies } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await tenantContext.run({ tenantId: "tenant-a", requestId: "req-1" }, async () => {
      await scoped.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]);
      expect(spies.aggregate).toHaveBeenCalledWith(
        [{ $match: { tenantId: "tenant-a" } }, { $group: { _id: "$status", count: { $sum: 1 } } }],
        undefined,
      );

      const forbiddenStages: Document[] = [
        { $lookup: { from: "other", localField: "_id", foreignField: "_id", as: "x" } },
        { $unionWith: { coll: "other" } },
        { $out: "leaked_collection" },
        { $merge: { into: "leaked_collection" } },
        {
          $facet: {
            sneaky: [
              { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "u" } },
            ],
          },
        },
      ];

      for (const stage of forbiddenStages) {
        await expect(scoped.aggregate([stage])).rejects.toThrow(ForbiddenError);
      }
    });
  });

  it("enforces optimistic concurrency on updateOneWithVersion and throws ConcurrencyError on conflict", async () => {
    const tenantContext = new AlsTenantContext();
    const { collection, spies } = createMockCollection();
    const scoped = new TenantScopedCollection<TestDoc>(collection, tenantContext);

    await tenantContext.run({ tenantId: "tenant-a", requestId: "req-1" }, async () => {
      await scoped.updateOneWithVersion("doc-1", 3, { $set: { status: "CONFIRMED" } });
      expect(spies.updateOne).toHaveBeenCalledWith(
        { tenantId: "tenant-a", _id: "doc-1", version: 3 },
        { $set: { status: "CONFIRMED" }, $inc: { version: 1 } },
        undefined,
      );

      spies.updateOne.mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });
      await expect(
        scoped.updateOneWithVersion("doc-1", 3, { $set: { status: "CANCELLED" } }),
      ).rejects.toThrow(ConcurrencyError);

      await expect(
        scoped.updateOneWithVersion("doc-1", -1, { $set: { status: "CANCELLED" } }),
      ).rejects.toThrow(ValidationError);

      await expect(
        scoped.updateOneWithVersion("doc-1", 3, { $set: { version: 99 } }),
      ).rejects.toThrow(ForbiddenError);
    });
  });
});
