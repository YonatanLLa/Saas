import { type ClientSession, ReadPreference } from "mongodb";
import type { TransactionSession, UnitOfWorkPort } from "../../application/unit-of-work.js";
import { InfrastructureError } from "../../domain/errors.js";
import type { MongoDatabase } from "./mongo-client.js";

const mongoSessions = new WeakMap<TransactionSession, ClientSession>();

export function wrapMongoSession(clientSession: ClientSession): TransactionSession {
  const token: TransactionSession = Object.freeze({ _brand: "TransactionSession" as const });
  mongoSessions.set(token, clientSession);
  return token;
}

export function unwrapMongoSession(session?: TransactionSession): ClientSession | undefined {
  if (session === undefined) {
    return undefined;
  }

  const clientSession = mongoSessions.get(session);
  if (!clientSession) {
    throw new InfrastructureError("Invalid or foreign TransactionSession passed to MongoDB", {
      code: "INVALID_TRANSACTION_SESSION",
    });
  }

  return clientSession;
}

export class MongoUnitOfWork implements UnitOfWorkPort {
  private readonly database: MongoDatabase;

  constructor(database: MongoDatabase) {
    this.database = database;
  }

  async withTransaction<T>(work: (session: TransactionSession) => Promise<T>): Promise<T> {
    const client = this.database.getClient();
    const clientSession = client.startSession();

    try {
      return await clientSession.withTransaction(
        async (activeSession) => {
          const wrapped = wrapMongoSession(activeSession);
          return work(wrapped);
        },
        {
          readConcern: { level: "majority" },
          writeConcern: { w: "majority" },
          readPreference: ReadPreference.PRIMARY,
        },
      );
    } finally {
      await clientSession.endSession();
    }
  }
}
