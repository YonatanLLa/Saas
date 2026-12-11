import { Decimal128 } from "mongodb";
import { describe, expect, it } from "vitest";
import { DomainRuleError, ValidationError } from "../../../src/shared/domain/errors.js";
import { Money } from "../../../src/shared/domain/money.js";
import {
  decimal128ToMoney,
  documentToMoney,
  moneyToDecimal128,
  moneyToDocument,
} from "../../../src/shared/infrastructure/database/decimal128.mapper.js";

describe("Money Value Object", () => {
  it("performs exact decimal addition without floating-point drift (0.10 + 0.20 === 0.30)", () => {
    const a = Money.fromDecimalString("0.10", "USD");
    const b = Money.fromDecimalString("0.20", "USD");
    const sum = a.add(b);

    expect(sum.equals(Money.fromDecimalString("0.30", "USD"))).toBe(true);
    expect(sum.toDecimalString()).toBe("0.3000");
    expect(sum.amountScaled).toBe(3_000n);
    expect(sum.currency).toBe("USD");
  });

  it("supports subtraction, negation, absolute value, and comparisons", () => {
    const a = Money.fromDecimalString("100.5000", "EUR");
    const b = Money.fromDecimalString("125.7500", "EUR");
    const diff = a.subtract(b);

    expect(diff.toDecimalString()).toBe("-25.2500");
    expect(diff.isNegative()).toBe(true);
    expect(diff.isPositive()).toBe(false);
    expect(diff.abs().toDecimalString()).toBe("25.2500");
    expect(diff.negate().toDecimalString()).toBe("25.2500");
    expect(a.compareTo(b)).toBe(-1);
    expect(b.compareTo(a)).toBe(1);
    expect(a.compareTo(Money.fromDecimalString("100.5", "eur"))).toBe(0);
    expect(Money.zero("MXN").isZero()).toBe(true);
  });

  it("constructs from minor units safely and forbids floating-point numbers", () => {
    const usd = Money.fromMinorUnits(1999, "USD");
    expect(usd.toDecimalString()).toBe("19.9900");

    const jpy = Money.fromMinorUnits(500n, "JPY", 0);
    expect(jpy.toDecimalString()).toBe("500.0000");

    expect(() => Money.fromMinorUnits(19.99, "USD")).toThrow(ValidationError);
    expect(() => Money.fromDecimalString(10.5 as unknown as string, "USD")).toThrow(
      ValidationError,
    );
    expect(() => Money.fromDecimalString("10.12345", "USD")).toThrow(ValidationError);
  });

  it("validates ISO 4217 currency codes and rejects cross-currency arithmetic", () => {
    expect(() => Money.fromDecimalString("10.00", "US")).toThrow(ValidationError);
    expect(() => Money.fromDecimalString("10.00", "ZZZ")).toThrow(ValidationError);
    expect(() => Money.fromDecimalString("10.00", "123")).toThrow(ValidationError);

    const usd = Money.fromDecimalString("10.00", "USD");
    const eur = Money.fromDecimalString("10.00", "EUR");

    expect(() => usd.add(eur)).toThrow(DomainRuleError);
    expect(() => usd.subtract(eur)).toThrow(DomainRuleError);
    expect(() => usd.compareTo(eur)).toThrow(DomainRuleError);
    expect(usd.equals(eur)).toBe(false);
  });

  it("multiplies by exact decimal strings with configurable HALF_UP and HALF_EVEN rounding", () => {
    const subtotal = Money.fromDecimalString("100.00", "MXN");
    const tax = subtotal.multiplyByDecimal("0.16");
    expect(tax.toDecimalString()).toBe("16.0000");

    // 0.0001 * 0.5 = 0.00005 -> HALF_UP rounds to 0.0001, HALF_EVEN rounds to 0.0000
    const tiny = Money.fromDecimalString("0.0001", "USD");
    expect(tiny.multiplyByDecimal("0.5", "HALF_UP").toDecimalString()).toBe("0.0001");
    expect(tiny.multiplyByDecimal("0.5", "HALF_EVEN").toDecimalString()).toBe("0.0000");

    // 0.0003 * 0.5 = 0.00015 -> HALF_EVEN rounds to even (0.0002)
    const threeTenThousandths = Money.fromDecimalString("0.0003", "USD");
    expect(threeTenThousandths.multiplyByDecimal("0.5", "HALF_EVEN").toDecimalString()).toBe(
      "0.0002",
    );

    expect(() => subtotal.multiplyByDecimal(0.16 as unknown as string)).toThrow(ValidationError);
  });

  it("allocates monetary totals across ratios without losing a single unit", () => {
    const total = Money.fromDecimalString("1.0000", "USD");
    const parts = total.allocate([1, 1, 1]);

    expect(parts.map((part) => part.toDecimalString())).toEqual(["0.3334", "0.3333", "0.3333"]);
    const reconstructed = parts.reduce((acc, part) => acc.add(part), Money.zero("USD"));
    expect(reconstructed.equals(total)).toBe(true);

    const withZero = total.allocate([0, 1, 1, 1]);
    expect(withZero[0]?.isZero()).toBe(true);
    const reconstructedWithZero = withZero.reduce((acc, part) => acc.add(part), Money.zero("USD"));
    expect(reconstructedWithZero.equals(total)).toBe(true);

    const negative = Money.fromDecimalString("-1.0000", "USD");
    const negParts = negative.allocate([1, 1, 1]);
    expect(negParts.map((part) => part.toDecimalString())).toEqual([
      "-0.3334",
      "-0.3333",
      "-0.3333",
    ]);

    expect(() => total.allocate([])).toThrow(ValidationError);
    expect(() => total.allocate([0, 0])).toThrow(ValidationError);
    expect(() => total.allocate([1, -1])).toThrow(ValidationError);
  });

  it("round-trips losslessly between Money and BSON Decimal128", () => {
    const samples = [
      Money.fromDecimalString("0.0000", "USD"),
      Money.fromDecimalString("0.3000", "USD"),
      Money.fromDecimalString("987654321098.4321", "COP"),
      Money.fromDecimalString("-42.0005", "EUR"),
    ];

    for (const original of samples) {
      const decimal = moneyToDecimal128(original);
      expect(decimal).toBeInstanceOf(Decimal128);

      const restored = decimal128ToMoney(decimal, original.currency);
      expect(restored.equals(original)).toBe(true);
      expect(restored.toDecimalString()).toBe(original.toDecimalString());

      const doc = moneyToDocument(original);
      expect(documentToMoney(doc).equals(original)).toBe(true);
    }

    expect(() => decimal128ToMoney(12.34 as unknown as Decimal128, "USD")).toThrow(ValidationError);
  });
});
