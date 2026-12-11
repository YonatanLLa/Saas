import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const nodeEnvSchema = z.enum(["development", "test", "production"]);
const logLevelSchema = z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

const envSchema = z.object({
  NODE_ENV: nodeEnvSchema.default("development"),
  HOST: z.string().trim().min(1, "HOST cannot be empty").default("0.0.0.0"),
  PORT: z.coerce
    .number({ message: "PORT must be a valid integer" })
    .int("PORT must be an integer")
    .min(1, "PORT must be between 1 and 65535")
    .max(65535, "PORT must be between 1 and 65535")
    .default(3000),
  LOG_LEVEL: logLevelSchema.default("info"),
  APP_NAME: z.string().trim().min(1, "APP_NAME cannot be empty").default("erp-saas-backend"),
  APP_VERSION: z.string().trim().min(1, "APP_VERSION cannot be empty").default("0.1.0"),
  MONGODB_URI: z
    .string({ message: "MONGODB_URI is required" })
    .trim()
    .min(1, "MONGODB_URI is required")
    .refine(
      (value) => value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
      "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    ),
  MONGODB_DB_NAME: z.string().trim().min(1, "MONGODB_DB_NAME cannot be empty").default("erp_saas"),
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((raw): readonly string[] =>
      raw
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),
});

export type NodeEnv = z.infer<typeof nodeEnvSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;
export type EnvConfig = Readonly<z.infer<typeof envSchema>>;

export interface EnvValidationIssue {
  readonly variable: string;
  readonly message: string;
}

export class EnvValidationError extends Error {
  readonly issues: readonly EnvValidationIssue[];

  constructor(issues: readonly EnvValidationIssue[]) {
    const formatted = issues.map((issue) => `  - ${issue.variable}: ${issue.message}`).join("\n");
    super(`Invalid environment configuration:\n${formatted}`);
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

export function parseEnv(raw: Readonly<Record<string, string | undefined>>): EnvConfig {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    const issues: EnvValidationIssue[] = result.error.issues.map((issue) => ({
      variable: issue.path.length > 0 ? issue.path.join(".") : "ENV",
      message: issue.message,
    }));
    throw new EnvValidationError(issues);
  }

  return Object.freeze(result.data);
}

export interface LoadEnvOptions {
  readonly envFilePath?: string;
  readonly loadDotEnv?: boolean;
}

export function loadEnv(options: LoadEnvOptions = {}): EnvConfig {
  const shouldLoadDotEnv = options.loadDotEnv ?? true;
  if (shouldLoadDotEnv) {
    const filePath = resolve(options.envFilePath ?? ".env");
    if (existsSync(filePath) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(filePath);
    }
  }

  return parseEnv(process.env);
}
