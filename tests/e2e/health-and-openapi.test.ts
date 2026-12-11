import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createContainer } from "../../src/composition/container.js";
import { buildServer } from "../../src/composition/server.js";
import { parseEnv } from "../../src/config/env.js";
import type {
  DatabaseHealthPort,
  DatabaseHealthStatus,
} from "../../src/shared/application/health.js";

function createTestServer(options: {
  nodeEnv?: "test" | "production";
  health: DatabaseHealthStatus;
}) {
  const env = parseEnv({
    NODE_ENV: options.nodeEnv ?? "test",
    LOG_LEVEL: "silent",
    APP_NAME: "erp-saas-backend",
    APP_VERSION: "0.1.0",
    MONGODB_URI: "mongodb://127.0.0.1:27017/erp_test?replicaSet=rs0",
    MONGODB_DB_NAME: "erp_test",
    CORS_ORIGINS: "https://erp.example.com",
  });

  const databaseHealth: DatabaseHealthPort = {
    async checkHealth() {
      return options.health;
    },
  };

  const container = createContainer({
    env,
    databaseHealth,
    clock: { now: () => new Date("2026-01-15T12:00:00.000Z") },
  });

  return buildServer(container);
}

describe("Health endpoints, OpenAPI 3.1 docs, and RFC 9457 Problem Details", () => {
  it("GET /health/live responds 200 with service metadata and x-request-id header", async () => {
    const app = await createTestServer({
      health: {
        ok: true,
        connected: true,
        isReplicaSet: true,
        replicaSetName: "rs0",
        latencyMs: 2,
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["x-request-id"]).toBeTruthy();

      const body = response.json();
      expect(body).toMatchObject({
        status: "ok",
        service: "erp-saas-backend",
        version: "0.1.0",
        timestamp: "2026-01-15T12:00:00.000Z",
      });
      expect(typeof body.uptimeSeconds).toBe("number");
    } finally {
      await app.close();
    }
  });

  it("GET /health/ready responds 200 when MongoDB Replica Set is healthy", async () => {
    const app = await createTestServer({
      health: {
        ok: true,
        connected: true,
        isReplicaSet: true,
        replicaSetName: "rs0",
        latencyMs: 4,
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: "ready",
        timestamp: "2026-01-15T12:00:00.000Z",
        checks: {
          mongodb: {
            status: "up",
            isReplicaSet: true,
            replicaSetName: "rs0",
            latencyMs: 4,
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  it("GET /health/ready responds 503 when MongoDB is disconnected", async () => {
    const app = await createTestServer({
      health: {
        ok: false,
        connected: false,
        isReplicaSet: false,
        latencyMs: 12,
        error: "MongoServerSelectionError: connection refused",
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        status: "not_ready",
        timestamp: "2026-01-15T12:00:00.000Z",
        checks: {
          mongodb: {
            status: "down",
            isReplicaSet: false,
            latencyMs: 12,
            error: "MongoServerSelectionError: connection refused",
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  it("GET /health/ready responds 503 when MongoDB is standalone (not a Replica Set)", async () => {
    const app = await createTestServer({
      health: {
        ok: false,
        connected: true,
        isReplicaSet: false,
        latencyMs: 3,
        error: "MongoDB node is not part of an active Replica Set",
      },
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json().checks.mongodb.isReplicaSet).toBe(false);
      expect(response.json().status).toBe("not_ready");
    } finally {
      await app.close();
    }
  });

  it("GET /docs/json exposes a valid OpenAPI 3.1 specification with health endpoints", async () => {
    const app = await createTestServer({
      health: {
        ok: true,
        connected: true,
        isReplicaSet: true,
        replicaSetName: "rs0",
        latencyMs: 1,
      },
    });

    try {
      const specResponse = await app.inject({
        method: "GET",
        url: "/docs/json",
      });

      expect(specResponse.statusCode).toBe(200);
      const spec = specResponse.json();
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.info.title).toBe("erp-saas-backend");
      expect(spec.paths["/health/live"]?.get).toBeDefined();
      expect(spec.paths["/health/ready"]?.get).toBeDefined();

      const uiResponse = await app.inject({
        method: "GET",
        url: "/docs",
      });
      expect([200, 302]).toContain(uiResponse.statusCode);
    } finally {
      await app.close();
    }
  });

  it("returns RFC 9457 application/problem+json for 404, Zod validation errors, and 500 in production", async () => {
    const app = await createTestServer({
      nodeEnv: "production",
      health: {
        ok: true,
        connected: true,
        isReplicaSet: true,
        replicaSetName: "rs0",
        latencyMs: 1,
      },
    });

    const typedApp = app.withTypeProvider<ZodTypeProvider>();
    typedApp.post(
      "/test-validation",
      {
        schema: {
          body: z.object({
            sku: z.string().min(3),
          }),
        },
      },
      async () => ({ ok: true }),
    );
    typedApp.get("/test-boom", async () => {
      throw new Error("Sensitive internal database detail that must not leak");
    });

    try {
      const notFound = await app.inject({
        method: "GET",
        url: "/does-not-exist",
        headers: { "x-request-id": "req-404-check" },
      });

      expect(notFound.statusCode).toBe(404);
      expect(notFound.headers["content-type"]).toContain("application/problem+json");
      expect(notFound.headers["x-request-id"]).toBe("req-404-check");
      expect(notFound.json()).toMatchObject({
        status: 404,
        title: "Not Found",
        code: "ROUTE_NOT_FOUND",
        requestId: "req-404-check",
        instance: "/does-not-exist",
      });

      const validationRes = await app.inject({
        method: "POST",
        url: "/test-validation",
        payload: { sku: "A" },
      });

      expect(validationRes.statusCode).toBe(400);
      expect(validationRes.headers["content-type"]).toContain("application/problem+json");
      const validationProblem = validationRes.json();
      expect(validationProblem.code).toBe("VALIDATION_ERROR");
      expect(validationProblem.requestId).toBeTruthy();
      expect(validationProblem.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: "sku" })]),
      );

      const boomRes = await app.inject({
        method: "GET",
        url: "/test-boom",
      });

      expect(boomRes.statusCode).toBe(500);
      expect(boomRes.headers["content-type"]).toContain("application/problem+json");
      const boomProblem = boomRes.json();
      expect(boomProblem.code).toBe("INTERNAL_SERVER_ERROR");
      expect(boomProblem.detail).toBe("An unexpected internal error occurred.");
      expect(JSON.stringify(boomProblem)).not.toContain("Sensitive internal database detail");
    } finally {
      await app.close();
    }
  });
});
