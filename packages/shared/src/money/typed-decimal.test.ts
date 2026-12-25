import { describe, expect, it } from "vitest";
import { cleanTypedDecimal, parseTypedDecimal } from "./typed-decimal.ts";

describe("parseTypedDecimal", () => {
  it.each([
    ["", ""],
    ["1250", "1250"],
    ["1250.5", "1250.5"],
    ["1250.", "1250"],
    [".5", "0.5"],
    [".", "0"],
    ["007", "7"],
    ["1.05", "1.05"],
    ["1,250.00", "1250.00"],
    ["1,20,000", "120000"],
    ["1,20,000.5", "120000.5"],
    ["12,50", "12.50"],
    ["1.250,50", "1250.50"],
    ["₹1,250.00", "1250.00"],
    ["INR 1,250", "1250"],
    ["Rs.50", "50"],
    ["1 250,00 €", "1250.00"],
  ])("reads %j as %j", (typed, expected) => {
    expect(parseTypedDecimal(typed, 2)).toBe(expected);
  });

  it.each(["-500", "−500", "(500)", "1e5", "12a5", "1.005", "1.2.3", "1,2505", "1.250.000"])("refuses %j", (typed) => {
    expect(parseTypedDecimal(typed, 2)).toBeNull();
  });

  it("lets every keystroke of a grouped number through", () => {
    for (const whole of ["1,250.50", "1,20,000", "12,50"]) {
      for (let i = 1; i <= whole.length; i += 1) expect(parseTypedDecimal(whole.slice(0, i), 2), whole.slice(0, i)).not.toBeNull();
    }
  });

  it("only groups with commas when the currency has no decimals", () => {
    expect(["1", "1,", "1,2", "1,25", "1,250"].map((s) => parseTypedDecimal(s, 0))).toEqual(["1", "1", "12", "125", "1250"]);
  });

  it("takes the .00 of a whole number, and nothing else after the point", () => {
    expect(["1250.", "1250.0", "1250.00", "1,250.00"].map((s) => parseTypedDecimal(s, 0))).toEqual(["1250", "1250", "1250", "1250"]);
    expect(["1.5", "1.05", "1.000"].map((s) => parseTypedDecimal(s, 0))).toEqual([null, null, null]);
  });

  it("keeps as many decimals as asked for", () => {
    expect(parseTypedDecimal("33.3333", 4)).toBe("33.3333");
    expect(parseTypedDecimal("33.33333", 4)).toBeNull();
  });

  it("drops only what surrounds the number", () => {
    expect(cleanTypedDecimal(" ₹1,250.00 ")).toBe("1,250.00");
    expect(cleanTypedDecimal("1e5")).toBe("1e5");
  });
});
