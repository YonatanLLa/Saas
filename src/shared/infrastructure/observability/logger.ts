import { type Logger, type LoggerOptions, pino } from "pino";
import type { TenantContextPort } from "../../application/tenant-context.js";

export interface CreateLoggerOptions {
  readonly level: string;
  readonly appName: string;
  readonly appVersion: string;
  readonly nodeEnv: "development" | "test" | "production";
  readonly tenantContext?: TenantContextPort | undefined;
  readonly pretty?: boolean | undefined;
}

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-api-key']",
  "*.password",
  "*.passwordHash",
  "*.secret",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.apiKey",
];

export function createLogger(options: CreateLoggerOptions): Logger {
  const usePretty = options.pretty ?? options.nodeEnv === "development";

  const loggerOptions: LoggerOptions = {
    name: options.appName,
    level: options.level,
    base: {
      service: options.appName,
      version: options.appVersion,
      env: options.nodeEnv,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    mixin() {
      const ctx = options.tenantContext?.getContext();
      if (!ctx) {
        return {};
      }

      const fields: Record<string, string> = {};
      if (ctx.tenantId.length > 0) {
        fields.tenantId = ctx.tenantId;
      }
      if (ctx.requestId.length > 0) {
        fields.requestId = ctx.requestId;
      }
      if (ctx.userId !== undefined && ctx.userId.length > 0) {
        fields.userId = ctx.userId;
      }
      return fields;
    },
    ...(usePretty
      ? {
          transport: {
            target: "pino-pretty",
            options: {
              colorize: true,
              translateTime: "SYS:standard",
              ignore: "pid,hostname",
            },
          },
        }
      : {}),
  };

  return pino(loggerOptions);
}
