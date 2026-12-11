import { describe, expect, it } from "vitest";
import { TenantContextMissingError } from "../../../src/shared/domain/errors.js";
import { AlsTenantContext } from "../../../src/shared/infrastructure/context/als-tenant-context.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("AlsTenantContext", () => {
  it("throws TenantContextMissingError when accessed outside an active context", () => {
    const context = new AlsTenantContext();

    expect(context.getContext()).toBeUndefined();
    expect(context.getTenantId()).toBeUndefined();
    expect(context.getRequestId()).toBeUndefined();
    expect(() => context.getRequiredContext()).toThrow(TenantContextMissingError);
    expect(() => context.getRequiredTenantId()).toThrow(TenantContextMissingError);
  });

  it("rejects empty or whitespace tenantId when requiring tenant context", () => {
    const context = new AlsTenantContext();

    context.run({ tenantId: "   ", requestId: "req-1" }, () => {
      expect(context.getTenantId()).toBeUndefined();
      expect(() => context.getRequiredTenantId()).toThrow(TenantContextMissingError);
    });
  });

  it("maintains strict async isolation between concurrent Tenant A and Tenant B executions", async () => {
    const context = new AlsTenantContext();

    const tenantAWork = context.run(
      { tenantId: "tenant-a", requestId: "req-a", userId: "user-a", actorType: "USER" },
      async () => {
        const snapshots: string[] = [];
        snapshots.push(context.getRequiredTenantId());
        await delay(15);
        snapshots.push(context.getRequiredTenantId());
        await Promise.resolve();
        snapshots.push(`${context.getRequiredTenantId()}:${context.getRequestId()}`);
        return snapshots;
      },
    );

    const tenantBWork = context.run(
      { tenantId: "tenant-b", requestId: "req-b", userId: "user-b", actorType: "API_KEY" },
      async () => {
        const snapshots: string[] = [];
        await delay(5);
        snapshots.push(context.getRequiredTenantId());
        await delay(20);
        snapshots.push(context.getRequiredTenantId());
        snapshots.push(`${context.getRequiredTenantId()}:${context.getRequestId()}`);
        return snapshots;
      },
    );

    const [aSnapshots, bSnapshots] = await Promise.all([tenantAWork, tenantBWork]);

    expect(aSnapshots).toEqual(["tenant-a", "tenant-a", "tenant-a:req-a"]);
    expect(bSnapshots).toEqual(["tenant-b", "tenant-b", "tenant-b:req-b"]);
    expect(context.getContext()).toBeUndefined();
  });

  it("restores outer context after a nested run completes", () => {
    const context = new AlsTenantContext();

    context.run({ tenantId: "tenant-outer", requestId: "req-outer" }, () => {
      expect(context.getRequiredTenantId()).toBe("tenant-outer");

      context.run({ tenantId: "tenant-inner", requestId: "req-inner" }, () => {
        expect(context.getRequiredTenantId()).toBe("tenant-inner");
      });

      expect(context.getRequiredTenantId()).toBe("tenant-outer");
    });
  });
});
