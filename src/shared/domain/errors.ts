export interface AppErrorOptions {
  readonly code?: string | undefined;
  readonly statusCode?: number | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly cause?: unknown;
  readonly isOperational?: boolean | undefined;
}

export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly isOperational: boolean;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? "INTERNAL_ERROR";
    this.statusCode = options.statusCode ?? 500;
    this.details = options.details;
    this.isOperational = options.isOperational ?? true;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options: Omit<AppErrorOptions, "statusCode"> = {}) {
    super(message, {
      ...options,
      code: options.code ?? "VALIDATION_ERROR",
      statusCode: 400,
    });
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message = "Authentication required",
    options: Omit<AppErrorOptions, "statusCode"> = {},
  ) {
    super(message, {
      ...options,
      code: options.code ?? "UNAUTHORIZED",
      statusCode: 401,
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Access denied", options: Omit<AppErrorOptions, "statusCode"> = {}) {
    super(message, {
      ...options,
      code: options.code ?? "FORBIDDEN",
      statusCode: 403,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found", options: Omit<AppErrorOptions, "statusCode"> = {}) {
    super(message, {
      ...options,
      code: options.code ?? "NOT_FOUND",
      statusCode: 404,
    });
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options: Omit<AppErrorOptions, "statusCode"> = {}) {
    super(message, {
      ...options,
      code: options.code ?? "CONFLICT",
      statusCode: 409,
    });
  }
}

export class ConcurrencyError extends AppError {
  constructor(
    message = "Concurrent modification detected",
    options: Omit<AppErrorOptions, "statusCode"> = {},
  ) {
    super(message, {
      ...options,
      code: options.code ?? "CONCURRENCY_CONFLICT",
      statusCode: 409,
    });
  }
}

export class DomainRuleError extends AppError {
  constructor(message: string, options: Omit<AppErrorOptions, "statusCode"> = {}) {
    super(message, {
      ...options,
      code: options.code ?? "DOMAIN_RULE_VIOLATION",
      statusCode: 422,
    });
  }
}

export class TenantContextMissingError extends AppError {
  constructor(
    message = "Tenant context is required for this operation",
    options: Omit<AppErrorOptions, "statusCode" | "code"> = {},
  ) {
    super(message, {
      ...options,
      code: "TENANT_CONTEXT_MISSING",
      statusCode: 500,
      isOperational: false,
    });
  }
}

export class InfrastructureError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, {
      ...options,
      code: options.code ?? "INFRASTRUCTURE_ERROR",
      statusCode: options.statusCode ?? 503,
      isOperational: options.isOperational ?? true,
    });
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
