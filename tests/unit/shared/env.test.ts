import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "../../../src/config/env.js";

describe("parseEnv", () => {
  it("parses minimal required variables and applies secure defaults", () => {
    const env = parseEnv({
      MONGODB_URI: "mongodb://127.0.0.1:27017/erp_saas?replicaSet=rs0",
    });

    expect(env.NODE_ENV).toBe("development");
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.APP_NAME).toBe("erp-saas-backend");
    expect(env.APP_VERSION).toBe("0.1.0");
    expect(env.MONGODB_DB_NAME).toBe("erp_saas");
    expect(env.CORS_ORIGINS).toEqual([]);
  });

  it("coerces PORT and splits comma-separated CORS_ORIGINS", () => {
    const env = parseEnv({
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "warn",
      APP_NAME: "erp-api",
      APP_VERSION: "1.2.3",
      MONGODB_URI: "mongodb+srv://cluster.example.net/erp",
      MONGODB_DB_NAME: "erp_prod",
      CORS_ORIGINS: "https://app.acme.com, https://admin.acme.com , ",
    });

    expect(env.NODE_ENV).toBe("production");
    expect(env.PORT).toBe(8080);
    expect(env.LOG_LEVEL).toBe("warn");
    expect(env.CORS_ORIGINS).toEqual(["https://app.acme.com", "https://admin.acme.com"]);
  });

  it("fails fast with EnvValidationError naming missing or invalid variables", () => {
    let caught: unknown;
    try {
      parseEnv({
        NODE_ENV: "staging",
        PORT: "99999",
        MONGODB_URI: "http://not-mongo:27017",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const err = caught as EnvValidationError;
    const variables = err.issues.map((issue) => issue.variable);
    expect(variables).toContain("NODE_ENV");
    expect(variables).toContain("PORT");
    expect(variables).toContain("MONGODB_URI");
    expect(err.message).toContain("MONGODB_URI");
    expect(err.message).toContain("PORT");
  });

  it("fails when MONGODB_URI is missing", () => {
    expect(() => parseEnv({})).toThrow(EnvValidationError);
  });
});
