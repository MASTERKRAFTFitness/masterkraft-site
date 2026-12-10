import { describe, expect, it } from "vitest";
import { applyFreightAllowance, freightAllowance, freightAllowanceFor, webPrice } from "./web-promotions";

describe("webPrice", () => {
  it("prices the SkiErg at $1,899 whatever the ERP says", () => {
    expect(webPrice("SCSTAR03", 1650)).toBe(1899);
    expect(webPrice(" scstar03 ", 1650)).toBe(1899);
    expect(webPrice("C2SKIERG", 1650)).toBe(1899);
  });

  it("leaves every other code at the ERP price", () => {
    expect(webPrice("SCRWAR04", 1375)).toBe(1375);
    expect(webPrice(undefined, 99)).toBe(99);
  });
});

describe("freightAllowance", () => {
  it("is $200 per SkiErg", () => {
    expect(freightAllowance([{ sku: "SCSTAR03", quantity: 1 }])).toBe(200);
    expect(freightAllowance([{ sku: "C2SKIERG", quantity: 1 }])).toBe(200);
    expect(freightAllowance([{ sku: "SCSTAR03", quantity: 2 }, { sku: "AMDBRH16", quantity: 4 }])).toBe(400);
  });

  it("is nothing for a cart without one", () => {
    expect(freightAllowance([{ sku: "SCSTACC04", quantity: 1 }])).toBe(0);
  });
});

describe("applyFreightAllowance", () => {
  const options = [
    { id: "a", price: 257.57 },
    { id: "b", price: 150 },
  ];

  it("takes the allowance off every option, never below $0", () => {
    expect(applyFreightAllowance(options, 200)).toEqual([
      { id: "a", price: 57.57 },
      { id: "b", price: 0 },
    ]);
  });

  it("returns the options untouched with no allowance", () => {
    expect(applyFreightAllowance(options, 0)).toBe(options);
  });
});

describe("freightAllowanceFor", () => {
  it("is $200 for the SkiErg under either code, nothing otherwise", () => {
    expect(freightAllowanceFor("SCSTAR03")).toBe(200);
    expect(freightAllowanceFor("c2skierg")).toBe(200);
    expect(freightAllowanceFor("SCRWAR04")).toBe(0);
    expect(freightAllowanceFor(undefined)).toBe(0);
  });
});
