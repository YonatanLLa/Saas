import { ValidationError } from "./errors.js";
import { isValidUuid } from "./id.js";
import { err, ok, type Result } from "./result.js";

export class TenantId {
  private readonly _value: string;

  private constructor(value: string) {
    this._value = value;
  }

  static create(value: string): TenantId {
    const result = TenantId.tryCreate(value);
    if (!result.ok) {
      throw result.error;
    }
    return result.value;
  }

  static tryCreate(value: string): Result<TenantId, ValidationError> {
    if (typeof value !== "string") {
      return err(new ValidationError("TenantId must be a string", { code: "INVALID_TENANT_ID" }));
    }

    const trimmed = value.trim();
    if (!isValidUuid(trimmed)) {
      return err(
        new ValidationError(`Invalid TenantId "${value}": expected a valid UUID`, {
          code: "INVALID_TENANT_ID",
        }),
      );
    }

    return ok(new TenantId(trimmed.toLowerCase()));
  }

  get value(): string {
    return this._value;
  }

  equals(other: TenantId): boolean {
    return this._value === other._value;
  }

  toString(): string {
    return this._value;
  }

  toJSON(): string {
    return this._value;
  }
}
