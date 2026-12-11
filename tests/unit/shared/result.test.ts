import { describe, expect, it } from "vitest";
import {
  err,
  flatMap,
  isErr,
  isOk,
  map,
  mapErr,
  ok,
  type Result,
  unwrapOr,
} from "../../../src/shared/domain/result.js";

describe("Result helpers", () => {
  it("constructs and narrows Ok values", () => {
    const res: Result<number, string> = ok(42);
    expect(isOk(res)).toBe(true);
    expect(isErr(res)).toBe(false);
    if (isOk(res)) {
      expect(res.value).toBe(42);
    }
  });

  it("constructs and narrows Err values", () => {
    const res: Result<number, string> = err("boom");
    expect(isOk(res)).toBe(false);
    expect(isErr(res)).toBe(true);
    if (isErr(res)) {
      expect(res.error).toBe("boom");
    }
  });

  it("maps Ok values and short-circuits Err values", () => {
    const mappedOk = map(ok(10), (n) => n * 2);
    expect(mappedOk).toEqual(ok(20));

    const failure = err("invalid") as Result<number, string>;
    const mappedErr = map(failure, (n) => n * 2);
    expect(mappedErr).toEqual(err("invalid"));
  });

  it("chains computations with flatMap and transforms errors with mapErr", () => {
    const divide = (a: number, b: number): Result<number, string> =>
      b === 0 ? err("DIVIDE_BY_ZERO") : ok(a / b);

    const chainedOk = flatMap(ok(10), (n) => divide(n, 2));
    expect(chainedOk).toEqual(ok(5));

    const chainedErr = flatMap(ok(10), (n) => divide(n, 0));
    expect(chainedErr).toEqual(err("DIVIDE_BY_ZERO"));

    const remapped = mapErr(chainedErr, (code) => ({ code }));
    expect(remapped).toEqual(err({ code: "DIVIDE_BY_ZERO" }));
  });

  it("returns fallback via unwrapOr on Err", () => {
    expect(unwrapOr(ok("present"), "fallback")).toBe("present");
    expect(unwrapOr(err("missing"), "fallback")).toBe("fallback");
  });
});
