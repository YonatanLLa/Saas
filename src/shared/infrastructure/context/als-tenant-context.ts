import { AsyncLocalStorage } from "node:async_hooks";
import type { TenantContextData, TenantContextPort } from "../../application/tenant-context.js";
import { TenantContextMissingError } from "../../domain/errors.js";

export class AlsTenantContext implements TenantContextPort {
  private readonly storage = new AsyncLocalStorage<TenantContextData>();

  run<T>(context: TenantContextData, fn: () => T): T {
    const frozenContext: TenantContextData = Object.freeze({
      ...context,
      tenantId: context.tenantId.trim(),
      requestId: context.requestId.trim(),
      ...(context.roles !== undefined ? { roles: Object.freeze([...context.roles]) } : {}),
    });

    return this.storage.run(frozenContext, fn);
  }

  getContext(): TenantContextData | undefined {
    return this.storage.getStore();
  }

  getRequiredContext(): TenantContextData {
    const ctx = this.storage.getStore();
    if (!ctx || ctx.tenantId.length === 0) {
      throw new TenantContextMissingError();
    }
    return ctx;
  }

  getTenantId(): string | undefined {
    const tenantId = this.storage.getStore()?.tenantId;
    return tenantId && tenantId.length > 0 ? tenantId : undefined;
  }

  getRequiredTenantId(): string {
    return this.getRequiredContext().tenantId;
  }

  getRequestId(): string | undefined {
    const requestId = this.storage.getStore()?.requestId;
    return requestId && requestId.length > 0 ? requestId : undefined;
  }
}
