import type {
  Collection,
  Document,
  Filter,
  OptionalUnlessRequiredId,
  Sort,
  UpdateFilter,
} from "mongodb";
import type { TenantContextPort } from "../../application/tenant-context.js";
import type { TransactionSession } from "../../application/unit-of-work.js";
import { ConcurrencyError, ForbiddenError, ValidationError } from "../../domain/errors.js";
import { unwrapMongoSession } from "./mongo-unit-of-work.js";

export interface TenantDocument extends Document {
  readonly _id: string;
  readonly tenantId: string;
  readonly version?: number | undefined;
}

export interface ScopedOperationOptions {
  readonly session?: TransactionSession | undefined;
}

export interface ScopedFindOptions extends ScopedOperationOptions {
  readonly sort?: Sort | undefined;
  readonly limit?: number | undefined;
  readonly skip?: number | undefined;
  readonly projection?: Document | undefined;
}

export interface UpdateResultSummary {
  readonly matchedCount: number;
  readonly modifiedCount: number;
}

export interface DeleteResultSummary {
  readonly deletedCount: number;
}

const FORBIDDEN_AGGREGATION_STAGES: ReadonlySet<string> = new Set([
  "$lookup",
  "$unionWith",
  "$out",
  "$merge",
  "$graphLookup",
  "$collStats",
  "$indexStats",
  "$currentOp",
  "$listSessions",
  "$listLocalSessions",
  "$changeStream",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function touchesField(fieldPath: string, targetField: string): boolean {
  return fieldPath === targetField || fieldPath.startsWith(`${targetField}.`);
}

function assertSafeFilter(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeFilter(item);
    }
    return;
  }

  if (!isPlainRecord(value)) {
    return;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (key === "$where") {
      throw new ForbiddenError("$where operator is forbidden in tenant-scoped queries", {
        code: "UNSAFE_QUERY_OPERATOR",
      });
    }
    assertSafeFilter(nested);
  }
}

function assertNoFieldMutation(
  update: UpdateFilter<Document>,
  fieldName: string,
  errorCode: string,
  errorMessage: string,
): void {
  if (!isPlainRecord(update)) {
    throw new ValidationError("Update specification must be an update operator object", {
      code: "INVALID_UPDATE_FILTER",
    });
  }

  for (const [operator, operand] of Object.entries(update)) {
    if (!operator.startsWith("$") && touchesField(operator, fieldName)) {
      throw new ForbiddenError(errorMessage, { code: errorCode });
    }

    if (!isPlainRecord(operand)) {
      continue;
    }

    for (const [key, val] of Object.entries(operand)) {
      if (touchesField(key, fieldName)) {
        throw new ForbiddenError(errorMessage, { code: errorCode });
      }
      if (operator === "$rename" && typeof val === "string" && touchesField(val, fieldName)) {
        throw new ForbiddenError(errorMessage, { code: errorCode });
      }
    }
  }
}

function assertNoTenantIdMutation(update: UpdateFilter<Document>): void {
  assertNoFieldMutation(
    update,
    "tenantId",
    "TENANT_ID_IMMUTABLE",
    "Modifying tenantId is forbidden on tenant-scoped documents",
  );
}

function assertSafeAggregationPipeline(pipeline: readonly Document[]): void {
  for (const stage of pipeline) {
    if (!isPlainRecord(stage)) {
      throw new ValidationError("Each aggregation pipeline stage must be an object", {
        code: "INVALID_AGGREGATION_STAGE",
      });
    }

    for (const [stageName, stageValue] of Object.entries(stage)) {
      if (FORBIDDEN_AGGREGATION_STAGES.has(stageName)) {
        throw new ForbiddenError(
          `Aggregation stage "${stageName}" is forbidden in TenantScopedCollection`,
          {
            code: "UNSAFE_AGGREGATION_STAGE",
            details: { stage: stageName },
          },
        );
      }

      if (stageName === "$facet" && isPlainRecord(stageValue)) {
        for (const subPipeline of Object.values(stageValue)) {
          if (Array.isArray(subPipeline)) {
            assertSafeAggregationPipeline(subPipeline as readonly Document[]);
          }
        }
      }
    }
  }
}

export class TenantScopedCollection<TDoc extends TenantDocument> {
  private readonly collection: Collection<TDoc>;
  private readonly tenantContext: TenantContextPort;

  constructor(collection: Collection<TDoc>, tenantContext: TenantContextPort) {
    this.collection = collection;
    this.tenantContext = tenantContext;
  }

  get collectionName(): string {
    return this.collection.collectionName;
  }

  private requireTenantId(): string {
    return this.tenantContext.getRequiredTenantId();
  }

  private buildScopedFilter(tenantId: string, filter?: Filter<TDoc>): Filter<TDoc> {
    if (!filter || Object.keys(filter).length === 0) {
      return { tenantId } as Filter<TDoc>;
    }

    assertSafeFilter(filter);
    return {
      $and: [{ tenantId }, filter],
    } as Filter<TDoc>;
  }

  async findById(id: TDoc["_id"], options: ScopedOperationOptions = {}): Promise<TDoc | null> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);
    const result = await this.collection.findOne(
      { tenantId, _id: id } as Filter<TDoc>,
      session ? { session } : undefined,
    );
    return result as TDoc | null;
  }

  async findOne(filter: Filter<TDoc>, options: ScopedFindOptions = {}): Promise<TDoc | null> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);
    const scopedFilter = this.buildScopedFilter(tenantId, filter);

    const result = await this.collection.findOne(scopedFilter, {
      ...(session ? { session } : {}),
      ...(options.sort !== undefined ? { sort: options.sort } : {}),
      ...(options.projection !== undefined ? { projection: options.projection } : {}),
    });

    return result as TDoc | null;
  }

  async findMany(filter?: Filter<TDoc>, options: ScopedFindOptions = {}): Promise<TDoc[]> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);
    const scopedFilter = this.buildScopedFilter(tenantId, filter);

    const cursor = this.collection.find(scopedFilter, {
      ...(session ? { session } : {}),
      ...(options.sort !== undefined ? { sort: options.sort } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.skip !== undefined ? { skip: options.skip } : {}),
      ...(options.projection !== undefined ? { projection: options.projection } : {}),
    });

    const docs = await cursor.toArray();
    return docs as TDoc[];
  }

  async count(filter?: Filter<TDoc>, options: ScopedOperationOptions = {}): Promise<number> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);
    const scopedFilter = this.buildScopedFilter(tenantId, filter);

    return this.collection.countDocuments(scopedFilter, session ? { session } : undefined);
  }

  async insertOne(
    doc: Omit<TDoc, "tenantId"> & { readonly tenantId?: string | undefined },
    options: ScopedOperationOptions = {},
  ): Promise<TDoc> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);

    if (doc.tenantId !== undefined && doc.tenantId !== tenantId) {
      throw new ForbiddenError("Document tenantId does not match the active tenant context", {
        code: "TENANT_ID_MISMATCH",
      });
    }

    const scopedDoc = {
      ...doc,
      tenantId,
    } as TDoc;

    await this.collection.insertOne(
      scopedDoc as OptionalUnlessRequiredId<TDoc>,
      session ? { session } : undefined,
    );

    return scopedDoc;
  }

  async updateOne(
    filter: Filter<TDoc>,
    update: UpdateFilter<TDoc>,
    options: ScopedOperationOptions = {},
  ): Promise<UpdateResultSummary> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);

    assertNoTenantIdMutation(update as UpdateFilter<Document>);
    const scopedFilter = this.buildScopedFilter(tenantId, filter);

    const result = await this.collection.updateOne(
      scopedFilter,
      update,
      session ? { session } : undefined,
    );

    return {
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    };
  }

  async updateOneWithVersion(
    id: TDoc["_id"],
    expectedVersion: number,
    update: UpdateFilter<TDoc>,
    options: ScopedOperationOptions = {},
  ): Promise<void> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);

    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new ValidationError("expectedVersion must be a non-negative integer", {
        code: "INVALID_VERSION",
      });
    }

    assertNoTenantIdMutation(update as UpdateFilter<Document>);
    assertNoFieldMutation(
      update as UpdateFilter<Document>,
      "version",
      "VERSION_MANAGED_AUTOMATICALLY",
      "Do not modify version directly when calling updateOneWithVersion",
    );

    const existingInc = isPlainRecord(update.$inc) ? update.$inc : {};
    const mergedUpdate = {
      ...update,
      $inc: {
        ...existingInc,
        version: 1,
      },
    } as unknown as UpdateFilter<TDoc>;

    const result = await this.collection.updateOne(
      {
        tenantId,
        _id: id,
        version: expectedVersion,
      } as Filter<TDoc>,
      mergedUpdate,
      session ? { session } : undefined,
    );

    if (result.matchedCount === 0) {
      throw new ConcurrencyError(
        `Optimistic concurrency conflict on collection "${this.collection.collectionName}" for id "${id}" at version ${expectedVersion}`,
        {
          details: {
            collection: this.collection.collectionName,
            id,
            expectedVersion,
          },
        },
      );
    }
  }

  async deleteOne(
    filter: Filter<TDoc>,
    options: ScopedOperationOptions = {},
  ): Promise<DeleteResultSummary> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);
    const scopedFilter = this.buildScopedFilter(tenantId, filter);

    const result = await this.collection.deleteOne(scopedFilter, session ? { session } : undefined);

    return {
      deletedCount: result.deletedCount,
    };
  }

  async aggregate<TResult extends Document = Document>(
    pipeline: readonly Document[],
    options: ScopedOperationOptions = {},
  ): Promise<TResult[]> {
    const tenantId = this.requireTenantId();
    const session = unwrapMongoSession(options.session);

    assertSafeAggregationPipeline(pipeline);

    const scopedPipeline: Document[] = [{ $match: { tenantId } }, ...pipeline];
    const cursor = this.collection.aggregate<TResult>(
      scopedPipeline,
      session ? { session } : undefined,
    );

    return cursor.toArray();
  }
}
