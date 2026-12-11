import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DatabaseHealthPort } from "../../application/health.js";
import type { Clock } from "../../domain/clock.js";

const livenessResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
  version: z.string(),
  timestamp: z.iso.datetime(),
  uptimeSeconds: z.number().nonnegative(),
});

const mongoCheckSchema = z.object({
  status: z.enum(["up", "down"]),
  isReplicaSet: z.boolean(),
  replicaSetName: z.string().optional(),
  latencyMs: z.number().nonnegative(),
  error: z.string().optional(),
});

const readinessReadyResponseSchema = z.object({
  status: z.literal("ready"),
  timestamp: z.iso.datetime(),
  checks: z.object({
    mongodb: mongoCheckSchema,
  }),
});

const readinessNotReadyResponseSchema = z.object({
  status: z.literal("not_ready"),
  timestamp: z.iso.datetime(),
  checks: z.object({
    mongodb: mongoCheckSchema,
  }),
});

export interface HealthRoutesDeps {
  readonly databaseHealth: DatabaseHealthPort;
  readonly appName: string;
  readonly appVersion: string;
  readonly clock: Clock;
}

export function registerHealthRoutes(app: FastifyInstance, deps: HealthRoutesDeps): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    "/health/live",
    {
      schema: {
        tags: ["Health"],
        summary: "Liveness probe",
        description: "Confirms the HTTP server process is alive and responsive.",
        response: {
          200: livenessResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      return reply.code(200).send({
        status: "ok",
        service: deps.appName,
        version: deps.appVersion,
        timestamp: deps.clock.now().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
      });
    },
  );

  typedApp.get(
    "/health/ready",
    {
      schema: {
        tags: ["Health"],
        summary: "Readiness probe",
        description:
          "Verifies MongoDB connectivity and confirms the database node belongs to an active Replica Set.",
        response: {
          200: readinessReadyResponseSchema,
          503: readinessNotReadyResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      const dbHealth = await deps.databaseHealth.checkHealth();
      const timestamp = deps.clock.now().toISOString();

      const mongoPayload = {
        status: dbHealth.ok ? ("up" as const) : ("down" as const),
        isReplicaSet: dbHealth.isReplicaSet,
        latencyMs: dbHealth.latencyMs,
        ...(dbHealth.replicaSetName !== undefined
          ? { replicaSetName: dbHealth.replicaSetName }
          : {}),
        ...(dbHealth.error !== undefined ? { error: dbHealth.error } : {}),
      };

      if (dbHealth.ok) {
        return reply.code(200).send({
          status: "ready",
          timestamp,
          checks: {
            mongodb: mongoPayload,
          },
        });
      }

      return reply.code(503).send({
        status: "not_ready",
        timestamp,
        checks: {
          mongodb: mongoPayload,
        },
      });
    },
  );
}
