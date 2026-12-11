import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import {
  createJsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { registerHealthRoutes } from "../shared/infrastructure/http/health.routes.js";
import { registerErrorHandlers } from "../shared/infrastructure/http/problem-details.js";
import type { AppContainer } from "./container.js";

const SWAGGER_SKIP_LIST = [
  "/docs",
  "/docs/",
  "/docs/json",
  "/docs/yaml",
  "/docs/initOAuth",
  "/docs/uiConfig",
  "/docs/*",
  "/docs/static/*",
] as const;

function resolveCorsOrigin(origins: readonly string[]): boolean | string[] {
  if (origins.includes("*")) {
    return true;
  }
  if (origins.length === 0) {
    return false;
  }
  return [...origins];
}

export async function buildServer(container: AppContainer): Promise<FastifyInstance> {
  const { env, idGenerator, logger } = container;

  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    requestIdHeader: "x-request-id",
    genReqId: (req) => {
      const header = req.headers["x-request-id"];
      if (typeof header === "string" && header.trim().length > 0) {
        return header.trim();
      }
      return idGenerator.generate();
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    return payload;
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
      },
    },
  });

  await app.register(cors, {
    origin: resolveCorsOrigin(env.CORS_ORIGINS),
    credentials: true,
    exposedHeaders: ["x-request-id"],
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: env.APP_NAME,
        version: env.APP_VERSION,
        description:
          "Enterprise Multi-Tenant ERP SaaS API (Node.js 24 LTS, Hexagonal Modular Monolith, MongoDB 8 Replica Set)",
      },
      tags: [{ name: "Health", description: "Process liveness and database readiness probes" }],
    },
    transform: createJsonSchemaTransform({
      skipList: SWAGGER_SKIP_LIST,
    }),
    transformObject: jsonSchemaTransformObject,
  });

  await app.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: true,
    },
  });

  registerErrorHandlers(app, {
    isProduction: env.NODE_ENV === "production",
  });

  registerHealthRoutes(app, {
    databaseHealth: container.databaseHealth,
    appName: env.APP_NAME,
    appVersion: env.APP_VERSION,
    clock: container.clock,
  });

  return app;
}
