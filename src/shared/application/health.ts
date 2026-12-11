export interface DatabaseHealthStatus {
  readonly ok: boolean;
  readonly connected: boolean;
  readonly isReplicaSet: boolean;
  readonly replicaSetName?: string | undefined;
  readonly latencyMs: number;
  readonly error?: string | undefined;
}

export interface DatabaseHealthPort {
  checkHealth(): Promise<DatabaseHealthStatus>;
}
