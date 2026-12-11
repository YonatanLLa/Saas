export type ActorType = "USER" | "API_KEY" | "SYSTEM";

export interface TenantContextData {
  readonly tenantId: string;
  readonly requestId: string;
  readonly userId?: string | undefined;
  readonly actorType?: ActorType | undefined;
  readonly roles?: readonly string[] | undefined;
}

export interface TenantContextPort {
  run<T>(context: TenantContextData, fn: () => T): T;
  getContext(): TenantContextData | undefined;
  getRequiredContext(): TenantContextData;
  getTenantId(): string | undefined;
  getRequiredTenantId(): string;
  getRequestId(): string | undefined;
}
