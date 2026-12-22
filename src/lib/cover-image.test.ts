import { describe, expect, it } from "vitest";
import { coverImage } from "@/lib/erp-catalogue";

const m = (code: string, image?: string) => ({ code, entry: { image } });

describe("coverImage", () => {
  it("passes over the solid small plates to the first gripped size", () => {
    expect(coverImage([m("MWWPOPR01", "1.25"), m("MWWPOPR02", "2.5"), m("MWWPOPR03", "5")])).toBe("5");
    expect(coverImage([m("MWWPOU08", "1.25"), m("MWWPOU11", "2.5"), m("MWWPOU14", "5")])).toBe("5");
  });

  it("uses a solid plate when nothing else has a photo", () => {
    expect(coverImage([m("MWWPOU02", "2.5"), m("MWWPOU03")])).toBe("2.5");
  });

  it("leaves every other range on its first size with a photo", () => {
    expect(coverImage([m("MMDBRH01"), m("MMDBRH03", "2.5"), m("MMDBRH04", "5")])).toBe("2.5");
    expect(coverImage([m("MMDBRH01")])).toBeUndefined();
  });
});
