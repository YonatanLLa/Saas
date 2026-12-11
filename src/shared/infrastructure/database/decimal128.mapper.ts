import { Decimal128 } from "mongodb";
import { ValidationError } from "../../domain/errors.js";
import { Money } from "../../domain/money.js";

export interface MoneyDocument {
  readonly amount: Decimal128;
  readonly currency: string;
}

export function moneyToDecimal128(money: Money): Decimal128 {
  return Decimal128.fromString(money.toDecimalString());
}

export function decimal128ToMoney(value: Decimal128, currency: string): Money {
  if (!(value instanceof Decimal128)) {
    throw new ValidationError("Expected a BSON Decimal128 value for monetary deserialization", {
      code: "INVALID_DECIMAL128",
    });
  }

  return Money.fromDecimalString(value.toString(), currency);
}

export function moneyToDocument(money: Money): MoneyDocument {
  return {
    amount: moneyToDecimal128(money),
    currency: money.currency,
  };
}

export function documentToMoney(doc: MoneyDocument): Money {
  return decimal128ToMoney(doc.amount, doc.currency);
}
