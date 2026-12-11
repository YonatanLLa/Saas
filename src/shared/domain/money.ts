import { DomainRuleError, ValidationError } from "./errors.js";

export const MONEY_SCALE = 4;
export const MONEY_SCALE_FACTOR = 10_000n;

export type RoundingMode = "HALF_UP" | "HALF_EVEN";

const DECIMAL_STRING_PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/;
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const SUPPORTED_ISO_CURRENCIES: ReadonlySet<string> = new Set(
  typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("currency") : [],
);

function normalizeCurrency(currency: string): string {
  if (typeof currency !== "string") {
    throw new ValidationError("Currency must be an ISO 4217 3-letter code string", {
      code: "INVALID_CURRENCY",
    });
  }

  const normalized = currency.trim().toUpperCase();
  if (
    !CURRENCY_CODE_PATTERN.test(normalized) ||
    (SUPPORTED_ISO_CURRENCIES.size > 0 && !SUPPORTED_ISO_CURRENCIES.has(normalized))
  ) {
    throw new ValidationError(`Invalid ISO 4217 currency code: "${currency}"`, {
      code: "INVALID_CURRENCY",
    });
  }

  return normalized;
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function divideWithRounding(absNumerator: bigint, divisor: bigint, rounding: RoundingMode): bigint {
  let quotient = absNumerator / divisor;
  const remainder = absNumerator % divisor;
  const twiceRemainder = remainder * 2n;

  if (twiceRemainder > divisor) {
    quotient += 1n;
  } else if (twiceRemainder === divisor) {
    if (rounding === "HALF_UP") {
      quotient += 1n;
    } else if (quotient % 2n !== 0n) {
      quotient += 1n;
    }
  }

  return quotient;
}

export class Money {
  readonly amountScaled: bigint;
  readonly currency: string;

  private constructor(amountScaled: bigint, currency: string) {
    this.amountScaled = amountScaled;
    this.currency = currency;
  }

  static zero(currency: string): Money {
    return new Money(0n, normalizeCurrency(currency));
  }

  static fromScaled(amountScaled: bigint, currency: string): Money {
    if (typeof amountScaled !== "bigint") {
      throw new ValidationError("Scaled monetary amount must be a bigint", {
        code: "INVALID_MONEY_AMOUNT",
      });
    }
    return new Money(amountScaled, normalizeCurrency(currency));
  }

  static fromDecimalString(amount: string, currency: string): Money {
    if (typeof amount !== "string") {
      throw new ValidationError(
        "Monetary amount must be a decimal string; floating-point numbers are forbidden",
        { code: "INVALID_MONEY_AMOUNT" },
      );
    }

    const normalizedCurrency = normalizeCurrency(currency);
    const trimmed = amount.trim();
    const match = DECIMAL_STRING_PATTERN.exec(trimmed);

    if (!match) {
      throw new ValidationError(`Invalid monetary decimal string: "${amount}"`, {
        code: "INVALID_MONEY_AMOUNT",
      });
    }

    const sign = match[1] === "-" ? -1n : 1n;
    const integerPart = match[2] ?? "0";
    const fractionalPart = match[3] ?? "";

    if (fractionalPart.length > MONEY_SCALE) {
      throw new ValidationError(
        `Monetary amount "${amount}" exceeds maximum scale of ${MONEY_SCALE} decimal places`,
        { code: "MONEY_SCALE_EXCEEDED" },
      );
    }

    const paddedFraction = fractionalPart.padEnd(MONEY_SCALE, "0");
    const absScaled = BigInt(integerPart) * MONEY_SCALE_FACTOR + BigInt(paddedFraction);
    const scaled = absScaled === 0n ? 0n : sign * absScaled;

    return new Money(scaled, normalizedCurrency);
  }

  static fromMinorUnits(minorUnits: bigint | number, currency: string, minorUnitDigits = 2): Money {
    const normalizedCurrency = normalizeCurrency(currency);

    if (
      !Number.isInteger(minorUnitDigits) ||
      minorUnitDigits < 0 ||
      minorUnitDigits > MONEY_SCALE
    ) {
      throw new ValidationError(`minorUnitDigits must be an integer between 0 and ${MONEY_SCALE}`, {
        code: "INVALID_MONEY_SCALE",
      });
    }

    let units: bigint;
    if (typeof minorUnits === "bigint") {
      units = minorUnits;
    } else if (typeof minorUnits === "number" && Number.isSafeInteger(minorUnits)) {
      units = BigInt(minorUnits);
    } else {
      throw new ValidationError(
        "Minor units must be a bigint or safe integer; floating-point numbers are forbidden",
        { code: "INVALID_MONEY_AMOUNT" },
      );
    }

    const scaleMultiplier = 10n ** BigInt(MONEY_SCALE - minorUnitDigits);
    return new Money(units * scaleMultiplier, normalizedCurrency);
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new DomainRuleError(
        `Currency mismatch: cannot operate on ${this.currency} and ${other.currency}`,
        {
          code: "MONEY_CURRENCY_MISMATCH",
          details: { leftCurrency: this.currency, rightCurrency: other.currency },
        },
      );
    }
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountScaled + other.amountScaled, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountScaled - other.amountScaled, this.currency);
  }

  multiplyByDecimal(factor: string, rounding: RoundingMode = "HALF_UP"): Money {
    if (typeof factor !== "string") {
      throw new ValidationError(
        "Multiplier must be a decimal string; floating-point numbers are forbidden",
        { code: "INVALID_MONEY_MULTIPLIER" },
      );
    }

    const trimmed = factor.trim();
    const match = DECIMAL_STRING_PATTERN.exec(trimmed);
    if (!match) {
      throw new ValidationError(`Invalid decimal multiplier: "${factor}"`, {
        code: "INVALID_MONEY_MULTIPLIER",
      });
    }

    const isNegativeFactor = match[1] === "-";
    const integerPart = match[2] ?? "0";
    const fractionalPart = match[3] ?? "";
    const factorUnscaled = BigInt(`${integerPart}${fractionalPart}`);
    const factorDivisor = 10n ** BigInt(fractionalPart.length);

    const absNumerator = absBigInt(this.amountScaled) * factorUnscaled;
    const roundedAbs = divideWithRounding(absNumerator, factorDivisor, rounding);
    const isResultNegative = this.amountScaled < 0n !== isNegativeFactor;
    const resultScaled = roundedAbs === 0n ? 0n : isResultNegative ? -roundedAbs : roundedAbs;

    return new Money(resultScaled, this.currency);
  }

  allocate(ratios: readonly (number | bigint)[]): Money[] {
    if (ratios.length === 0) {
      throw new ValidationError("Allocation ratios must not be empty", {
        code: "INVALID_ALLOCATION_RATIOS",
      });
    }

    const normalizedRatios: bigint[] = [];
    let totalRatio = 0n;

    for (const ratio of ratios) {
      let value: bigint;
      if (typeof ratio === "bigint") {
        value = ratio;
      } else if (typeof ratio === "number" && Number.isSafeInteger(ratio)) {
        value = BigInt(ratio);
      } else {
        throw new ValidationError(
          "Allocation ratios must be non-negative safe integers or bigints",
          {
            code: "INVALID_ALLOCATION_RATIOS",
          },
        );
      }

      if (value < 0n) {
        throw new ValidationError("Allocation ratios cannot be negative", {
          code: "INVALID_ALLOCATION_RATIOS",
        });
      }

      normalizedRatios.push(value);
      totalRatio += value;
    }

    if (totalRatio <= 0n) {
      throw new ValidationError("Sum of allocation ratios must be greater than zero", {
        code: "INVALID_ALLOCATION_RATIOS",
      });
    }

    const sign = this.amountScaled < 0n ? -1n : 1n;
    const absTotal = absBigInt(this.amountScaled);

    const shares: bigint[] = [];
    let allocated = 0n;

    for (const ratio of normalizedRatios) {
      const share = (absTotal * ratio) / totalRatio;
      shares.push(share);
      allocated += share;
    }

    let remainder = absTotal - allocated;
    for (let i = 0; i < normalizedRatios.length && remainder > 0n; i += 1) {
      const ratio = normalizedRatios[i];
      const current = shares[i];
      if (ratio !== undefined && ratio > 0n && current !== undefined) {
        shares[i] = current + 1n;
        remainder -= 1n;
      }
    }

    return shares.map((share) => new Money(share === 0n ? 0n : sign * share, this.currency));
  }

  negate(): Money {
    return new Money(this.amountScaled === 0n ? 0n : -this.amountScaled, this.currency);
  }

  abs(): Money {
    return new Money(absBigInt(this.amountScaled), this.currency);
  }

  isZero(): boolean {
    return this.amountScaled === 0n;
  }

  isPositive(): boolean {
    return this.amountScaled > 0n;
  }

  isNegative(): boolean {
    return this.amountScaled < 0n;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amountScaled === other.amountScaled;
  }

  compareTo(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    if (this.amountScaled < other.amountScaled) return -1;
    if (this.amountScaled > other.amountScaled) return 1;
    return 0;
  }

  toDecimalString(): string {
    const sign = this.amountScaled < 0n ? "-" : "";
    const abs = absBigInt(this.amountScaled);
    const integerPart = abs / MONEY_SCALE_FACTOR;
    const fractionalPart = (abs % MONEY_SCALE_FACTOR).toString().padStart(MONEY_SCALE, "0");
    return `${sign}${integerPart.toString()}.${fractionalPart}`;
  }

  toJSON(): { readonly amount: string; readonly currency: string } {
    return {
      amount: this.toDecimalString(),
      currency: this.currency,
    };
  }
}
