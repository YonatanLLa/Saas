import type { FastifyError, FastifyInstance } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  ResponseSerializationError,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { isAppError } from "../../domain/errors.js";

export const PROBLEM_CONTENT_TYPE = "application/problem+json; charset=utf-8";

export const problemFieldErrorSchema = z.object({
  field: z.string(),
  message: z.string(),
  code: z.string(),
});

export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  detail: z.string(),
  instance: z.string(),
  code: z.string(),
  requestId: z.string(),
  errors: z.array(problemFieldErrorSchema).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ProblemFieldError = z.infer<typeof problemFieldErrorSchema>;
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

const STATUS_TITLES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

function getStatusTitle(status: number): string {
  return STATUS_TITLES[status] ?? (status >= 500 ? "Internal Server Error" : "Error");
}

function problemTypeUri(code: string): string {
  const slug = code.toLowerCase().replaceAll("_", "-");
  return `urn:erp-saas:problem:${slug}`;
}

function isFastifyHttpError(error: unknown): error is FastifyError & { statusCode: number } {
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof (error as { statusCode: unknown }).statusCode === "number"
  );
}

export function toProblemDetails(
  error: unknown,
  request: { readonly id: string; readonly url: string },
  isProduction: boolean,
): ProblemDetails {
  if (hasZodFastifySchemaValidationErrors(error)) {
    const fieldErrors: ProblemFieldError[] = error.validation.map((issue) => ({
      field: issue.instancePath.replace(/^\//, "").replaceAll("/", ".") || "request",
      message: issue.message ?? "Invalid value",
      code: issue.keyword,
    }));

    return {
      type: problemTypeUri("VALIDATION_ERROR"),
      title: getStatusTitle(400),
      status: 400,
      detail: "One or more request fields failed validation.",
      instance: request.url,
      code: "VALIDATION_ERROR",
      requestId: request.id,
      errors: fieldErrors,
    };
  }

  if (isAppError(error)) {
    const status = error.statusCode;
    const hideInternal = isProduction && status >= 500;

    return {
      type: problemTypeUri(error.code),
      title: getStatusTitle(status),
      status,
      detail: hideInternal ? "An unexpected internal error occurred." : error.message,
      instance: request.url,
      code: error.code,
      requestId: request.id,
      ...(error.details !== undefined && !hideInternal ? { details: { ...error.details } } : {}),
    };
  }

  if (error instanceof ResponseSerializationError) {
    return {
      type: problemTypeUri("RESPONSE_SERIALIZATION_ERROR"),
      title: getStatusTitle(500),
      status: 500,
      detail: isProduction
        ? "An unexpected internal error occurred."
        : `Response serialization failed for ${error.method} ${error.url}`,
      instance: request.url,
      code: "RESPONSE_SERIALIZATION_ERROR",
      requestId: request.id,
    };
  }

  if (isFastifyHttpError(error) && error.statusCode >= 400 && error.statusCode < 500) {
    const code =
      typeof error.code === "string" && error.code.length > 0 ? error.code : "HTTP_ERROR";
    return {
      type: problemTypeUri(code),
      title: getStatusTitle(error.statusCode),
      status: error.statusCode,
      detail: error.message || getStatusTitle(error.statusCode),
      instance: request.url,
      code,
      requestId: request.id,
    };
  }

  return {
    type: problemTypeUri("INTERNAL_SERVER_ERROR"),
    title: getStatusTitle(500),
    status: 500,
    detail: isProduction
      ? "An unexpected internal error occurred."
      : error instanceof Error
        ? error.message
        : "An unexpected internal error occurred.",
    instance: request.url,
    code: "INTERNAL_SERVER_ERROR",
    requestId: request.id,
  };
}

export interface RegisterErrorHandlersOptions {
  readonly isProduction: boolean;
}

export function registerErrorHandlers(
  app: FastifyInstance,
  options: RegisterErrorHandlersOptions,
): void {
  app.setErrorHandler((error, request, reply) => {
    const problem = toProblemDetails(
      error,
      { id: request.id, url: request.url },
      options.isProduction,
    );

    if (problem.status >= 500) {
      request.log.error(
        { err: error, code: problem.code, status: problem.status },
        "Unhandled server error",
      );
    } else {
      request.log.warn(
        { code: problem.code, status: problem.status, detail: problem.detail },
        "Client request error",
      );
    }

    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });

  app.setNotFoundHandler((request, reply) => {
    const problem: ProblemDetails = {
      type: problemTypeUri("ROUTE_NOT_FOUND"),
      title: getStatusTitle(404),
      status: 404,
      detail: `Route ${request.method} ${request.url} not found.`,
      instance: request.url,
      code: "ROUTE_NOT_FOUND",
      requestId: request.id,
    };

    return reply.code(404).type(PROBLEM_CONTENT_TYPE).send(problem);
  });
}
