import { type Db, MongoClient, type MongoClientOptions } from "mongodb";
import type { DatabaseHealthPort, DatabaseHealthStatus } from "../../application/health.js";
import { InfrastructureError } from "../../domain/errors.js";

export interface MongoDatabaseConfig {
  readonly uri: string;
  readonly dbName: string;
  readonly clientOptions?: MongoClientOptions | undefined;
}

interface HelloCommandResult {
  readonly ok?: number;
  readonly setName?: string;
  readonly isWritablePrimary?: boolean;
  readonly ismaster?: boolean;
  readonly secondary?: boolean;
}

export class MongoDatabase implements DatabaseHealthPort {
  private readonly config: MongoDatabaseConfig;
  private client: MongoClient | undefined;
  private db: Db | undefined;

  constructor(config: MongoDatabaseConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (this.client && this.db) {
      return;
    }

    try {
      const client = new MongoClient(this.config.uri, {
        serverSelectionTimeoutMS: 5000,
        ...this.config.clientOptions,
      });

      await client.connect();
      this.client = client;
      this.db = client.db(this.config.dbName);
    } catch (error) {
      throw new InfrastructureError("Failed to connect to MongoDB", {
        code: "MONGODB_CONNECTION_ERROR",
        cause: error,
      });
    }
  }

  async disconnect(): Promise<void> {
    if (!this.client) {
      return;
    }

    const clientToClose = this.client;
    this.client = undefined;
    this.db = undefined;
    await clientToClose.close();
  }

  isConnected(): boolean {
    return this.client !== undefined && this.db !== undefined;
  }

  getClient(): MongoClient {
    if (!this.client) {
      throw new InfrastructureError("MongoDB client is not connected", {
        code: "MONGODB_NOT_CONNECTED",
      });
    }
    return this.client;
  }

  getDb(): Db {
    if (!this.db) {
      throw new InfrastructureError("MongoDB database is not connected", {
        code: "MONGODB_NOT_CONNECTED",
      });
    }
    return this.db;
  }

  async checkHealth(): Promise<DatabaseHealthStatus> {
    const start = performance.now();

    if (!this.db) {
      return {
        ok: false,
        connected: false,
        isReplicaSet: false,
        latencyMs: Math.round(performance.now() - start),
        error: "MongoDB client is not connected",
      };
    }

    try {
      const hello = (await this.db
        .admin()
        .command({ hello: 1, maxTimeMS: 3000 })) as HelloCommandResult;
      const latencyMs = Math.round(performance.now() - start);
      const replicaSetName =
        typeof hello.setName === "string" && hello.setName.length > 0 ? hello.setName : undefined;
      const isActiveMember =
        hello.isWritablePrimary === true || hello.ismaster === true || hello.secondary === true;
      const isReplicaSet = replicaSetName !== undefined && isActiveMember;

      if (!isReplicaSet) {
        return {
          ok: false,
          connected: true,
          isReplicaSet: false,
          latencyMs,
          error: "MongoDB node is not part of an active Replica Set",
        };
      }

      return {
        ok: true,
        connected: true,
        isReplicaSet: true,
        replicaSetName,
        latencyMs,
      };
    } catch (error) {
      return {
        ok: false,
        connected: false,
        isReplicaSet: false,
        latencyMs: Math.round(performance.now() - start),
        error: error instanceof Error ? error.message : "Unknown MongoDB health check error",
      };
    }
  }
}
