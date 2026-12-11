export interface TransactionSession {
  readonly _brand: "TransactionSession";
}

export interface UnitOfWorkPort {
  withTransaction<T>(work: (session: TransactionSession) => Promise<T>): Promise<T>;
}
