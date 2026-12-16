// The Merchant Center feed. What is tested here is what gets an account
// suspended if it drifts: a price that disagrees with the landing page, an item
// advertised out of stock, a range flattened into one item, or a made-up
// identifier.
import { describe, expect, it, vi } from "vitest";
import type { UnleashedMap } from "@/lib/unleashed";

// The snapshot holds one page whose name disagrees with the ERP's, which is the
// case displayName exists for.
vi.mock("@/lib/catalogue", () => ({
  allProducts: () => [],
  variationsFor: () => [],
  productBySlug: (slug: string) =>
    slug === "change-plates"
      ? {
          name: "Fractional Change Plates",
          short_description: "<p>Milled steel change plates for the last 2.5kg of a lift.</p>",
        }
      : undefined,
}));

// Authored copy is a fixture too, so a new entry in product-copy.json cannot
// change what these tests read. Empty unless a test fills it.
const authored = vi.hoisted(() => ({ copy: {} as Record<string, { short: string; body?: string[]; features?: string[] }> }));
vi.mock("@/lib/product-copy", () => ({
  productCopy: (slug: string) => authored.copy[slug],
  productCopyHtml: () => undefined,
}));

// Only the slugs under test are advertised, so the fixtures below do not have
// to be kept in step with the real allowlist.
vi.mock("@/lib/merchant-feed-allowlist", () => ({
  FREIGHT_VERIFIED_SLUGS: new Set(["change-plates", "speed-rope", "gone-cold", "coloured-bumper-plates"]),
}));

const { buildFeed, feedToXml, channelAvailability, feedTitle, feedPrice, priceBand, withoutSizeSuffix } = await import("@/lib/merchant-feed");

const measured = { widthCm: 30, depthCm: 30, heightCm: 12, weightKg: 8 };

const entry = (name: string, over: Record<string, unknown> = {}) => ({
  price: 46,
  stock: 4,
  name,
  brand: "MK",
  // Group AND subgroup, as the real ERP carries them — the taxonomy map keys on
  // "Group > Subgroup", so a fixture with only a group tests nothing.
  group: "Weightlifting",
  subgroup: "Weight Plates",
  sellable: true,
  image: "https://cdn.example/plate.jpg",
  ...measured,
  ...over,
});

const map = (over: Record<string, unknown> = {}): UnleashedMap =>
  ({
    MWWPCP01: entry("Change Plates - 0.5kg", { price: 26 }),
    MWWPCP02: entry("Change Plates - 1kg", { price: 46 }),
    MBSARO01: entry("Speed Rope", { group: "Body Weight", subgroup: "Speed & Agility", price: 25 }),
    ...over,
  }) as unknown as UnleashedMap;

describe("building the feed", () => {
  // A solid 1.25kg plate must not be advertised with the range's gripped 5kg photo.
  it("leaves out a size that needs its own photo until it has one", () => {
    const plates = (image?: string) =>
      map({
        MWWPOU08: entry("Olympic Urethane Weight Plates (4 Grip) - 1.25kg", { image }),
        MWWPOU14: entry("Olympic Urethane Weight Plates (4 Grip) - 5kg"),
      });
    const without = buildFeed(plates(undefined));
    expect(without.items.map((i) => i.id)).toContain("MWWPOU14");
    expect(without.items.map((i) => i.id)).not.toContain("MWWPOU08");
    expect(without.rejected).toContainEqual(expect.objectContaining({ code: "MWWPOU08", reason: "needs its own photo" }));
    expect(buildFeed(plates("https://cdn.example/solid.jpg")).items.map((i) => i.id)).toContain("MWWPOU08");
  });

  it("publishes one item per ERP code, not one per page", () => {
    const { items } = buildFeed(map());
    expect(items.map((i) => i.id)).toEqual(["MBSARO01", "MWWPCP01", "MWWPCP02"]);
  });

  it("prices each size at its own price, GST inclusive", () => {
    const { items } = buildFeed(map());
    const byId = Object.fromEntries(items.map((i) => [i.id, i.price]));
    // The range's two sizes cost different amounts. Publishing both at the
    // cheapest — which is what ErpUnit.price holds — is the price mismatch that
    // gets items disapproved against their own landing page.
    expect(byId.MWWPCP01).toBe("26.00 AUD");
    expect(byId.MWWPCP02).toBe("46.00 AUD");
  });

  it("lists each size of a range as its own product, with no item_group_id", () => {
    const { items } = buildFeed(map());
    const plates = items.filter((i) => i.id.startsWith("MWWPCP"));
    expect(plates.length).toBeGreaterThan(1);
    expect(feedToXml(items)).not.toContain("item_group_id");
  });

  // The same URL as the size's offer in the page's ProductGroup, which opens the
  // page with that size picked. A single product keeps its bare page.
  it("links each size of a range to its own ?size= URL", () => {
    const { items } = buildFeed(map());
    expect(items.find((i) => i.id === "MWWPCP02")?.link).toMatch(/\/product\/change-plates\?size=MWWPCP02$/);
    expect(items.find((i) => i.id === "MBSARO01")?.link).toMatch(/\/product\/speed-rope$/);
  });

  it("never claims a GTIN it does not have", () => {
    const xml = feedToXml(buildFeed(map()).items);
    expect(xml).toContain("<g:identifier_exists>no</g:identifier_exists>");
    expect(xml).not.toContain("<g:gtin>");
    expect(xml).toContain("<g:mpn>MWWPCP01</g:mpn>");
  });

  // Left out, Google crawled the page and listed it anyway, with no weight.
  it("lists China stock as a backorder 8 weeks out, with its weight", () => {
    const now = new Date("2026-10-28T03:00:00Z");
    const { items } = buildFeed(map({ MWWPCP02: entry("Change Plates - 1kg", { stock: 0, stockChina: 40 }) }), { now });
    const item = items.find((i) => i.id === "MWWPCP02");
    expect(item?.availability).toBe("backorder");
    expect(item?.availabilityDate).toBe("2026-12-23T00:00:00Z");
    expect(item?.customLabel0).toBe("backorder-overseas");
    expect(item?.shippingWeightKg).toBe(8);
    const xml = feedToXml(items);
    expect(xml).toContain("<g:availability>backorder</g:availability>");
    expect(xml).toContain("<g:availability_date>2026-12-23T00:00:00Z</g:availability_date>");
  });

  it("lists a made-to-order code as a backorder 12 weeks out", () => {
    const now = new Date("2026-10-28T03:00:00Z");
    const { items } = buildFeed(map({ MWWPCP02: entry("Change Plates - 1kg", { stock: 0 }) }), { now });
    const item = items.find((i) => i.id === "MWWPCP02");
    expect(item?.availability).toBe("backorder");
    expect(item?.availabilityDate).toBe("2027-01-20T00:00:00Z");
    expect(item?.customLabel0).toBe("backorder-made-to-order");
  });

  it("never labels a backorder for spend, even on the verified allowlist", () => {
    const { items } = buildFeed(map({ MWWPCP02: entry("Change Plates - 1kg", { stock: 0 }) }), {
      promotion: { MWWPCP02: "ads-vic" },
    });
    const item = items.find((i) => i.id === "MWWPCP02");
    expect(item?.customLabel0).toBe("backorder-made-to-order");
    expect(item?.customLabel3).toBeUndefined();
    expect(item?.customLabel4).toBeUndefined();
  });

  it("gives an in-stock code no availability_date", () => {
    const { items } = buildFeed(map());
    expect(items.every((i) => i.availability === "in_stock")).toBe(true);
    expect(feedToXml(items)).not.toContain("availability_date");
  });

  it("drops a code with no price rather than advertising it at zero", () => {
    const { items, rejected } = buildFeed(map({ MWWPCP02: entry("Change Plates - 1kg", { price: 0 }) }));
    expect(items.map((i) => i.id)).not.toContain("MWWPCP02");
    expect(rejected).toContainEqual({ code: "MWWPCP02", unit: "change-plates", reason: "no price" });
  });

  it("drops a code whose freight cannot be quoted", () => {
    const unmeasured = entry("Change Plates - 1kg", { widthCm: undefined, depthCm: undefined, heightCm: undefined });
    const { items } = buildFeed(map({ MWWPCP02: unmeasured }));
    // It would reach checkout and stop there, so it must not be a landing page
    // for a paid click.
    expect(items.map((i) => i.id)).not.toContain("MWWPCP02");
  });

  it("publishes everything eligible, because a free listing costs nothing", () => {
    // Narrowing the FEED does not control spend — a campaign does. What the
    // feed must do is carry the distinction, so a paid campaign can filter on it
    // later without a redeploy.
    const { items } = buildFeed(map({ MZZUNK01: entry("Unvetted Thing", { group: "Cardio", subgroup: "Bikes" }) }));
    expect(items.map((i) => i.id)).toContain("MZZUNK01");
  });

  it("tags the freight-verified so a campaign can bid on only those", () => {
    const { items } = buildFeed(map({ MZZUNK01: entry("Unvetted Thing", { group: "Cardio", subgroup: "Bikes" }) }));
    const label = Object.fromEntries(items.map((i) => [i.id, i.customLabel0]));
    expect(label.MWWPCP01).toBe("freight-verified");
    expect(label.MZZUNK01).toBe("unverified");
  });

  it("narrows to the verified set only when explicitly asked", () => {
    const { items } = buildFeed(map({ MZZUNK01: entry("Unvetted Thing", { group: "Cardio", subgroup: "Bikes" }) }), {
      verifiedOnly: true,
    });
    expect(items.map((i) => i.id)).not.toContain("MZZUNK01");
    expect(items.map((i) => i.id)).toContain("MWWPCP01");
  });

  it("puts the label in the XML where Merchant Center reads it", () => {
    const xml = feedToXml(buildFeed(map()).items);
    expect(xml).toContain("<g:custom_label_0>freight-verified</g:custom_label_0>");
  });
});

describe("descriptions", () => {
  // The bug this pins: the feed read product-copy.json only, so 118 of 127
  // items advertised "Buy X at MASTERKRAFT. $20.00 inc. GST." while their own
  // landing page served real copy from the WooCommerce snapshot.
  const withPage = (over = {}) =>
    map({ MWWPCP01: { ...entry("Change Plates - 0.5kg", { price: 26 }), ...over } });

  it("uses the snapshot's copy rather than the generated string", () => {
    const { items } = buildFeed(withPage());
    const d = items.find((i) => i.id === "MWWPCP01")!.description;
    expect(d).toBe("Milled steel change plates for the last 2.5kg of a lift.");
    expect(d).not.toMatch(/^Buy /);
  });

  it("strips the snapshot's HTML, which Merchant Center rejects", () => {
    const { items } = buildFeed(withPage());
    expect(items.find((i) => i.id === "MWWPCP01")!.description).not.toMatch(/[<>]/);
  });

  it("lets an editor's database row win over the snapshot", () => {
    const { items } = buildFeed(withPage(), {
      content: { "change-plates": { short: "The edited sentence." } },
    });
    expect(items.find((i) => i.id === "MWWPCP01")!.description).toBe("The edited sentence.");
  });

  it("sends the authored body and features, not just the one-line summary", () => {
    // The bug this pins: only `short` reached the feed, so a page with written
    // paragraphs advertised twenty words and Merchant Center scored it thin.
    authored.copy["change-plates"] = {
      short: "Change plates for the small jumps.",
      body: ["A pair adds 2.5kg to the bar."],
      features: ["1.25kg and 2.5kg", "Olympic fit"],
    };
    try {
      const { items } = buildFeed(withPage());
      expect(items.find((i) => i.id === "MWWPCP01")!.description).toBe(
        "Change plates for the small jumps. A pair adds 2.5kg to the bar. Features: 1.25kg and 2.5kg; Olympic fit.",
      );
    } finally {
      authored.copy = {};
    }
  });

  it("uses an editor's body over the authored one, as prose", () => {
    const { items } = buildFeed(withPage(), {
      content: { "change-plates": { short: "Edited.", html: "<p>Edited body.</p><ul><li>One</li><li>Two</li></ul>" } },
    });
    expect(items.find((i) => i.id === "MWWPCP01")!.description).toBe("Edited. Edited body. One; Two.");
  });

  it("falls back to the generated string only when nothing else exists", () => {
    // MBSARO01's slug has no snapshot page in the mock and no JSON entry.
    const { items } = buildFeed(map());
    expect(items.find((i) => i.id === "MBSARO01")!.description).toMatch(/^Buy .* at MASTERKRAFT\./);
  });
});

describe("google product category", () => {
  // The earlier version of this map invented paths — "Weightlifting > Weight
  // Plates", "Dumbbells", "Kettlebells" — none of which exist in Google's
  // taxonomy. 34 items carried one and would have been rejected outright.
  it("emits numeric taxonomy ids, never a hand-written path", () => {
    const { items } = buildFeed(map());
    for (const i of items) expect(i.googleProductCategory).toMatch(/^\d+$/);
  });

  it("maps on the ERP subgroup, which is where the precision is", () => {
    // Weight Plates are Free Weights (3164), not the Exercise & Fitness parent.
    const { items } = buildFeed(map());
    expect(items.find((i) => i.id === "MWWPCP01")!.googleProductCategory).toBe("3164");
  });

  it("falls back to the parent for a subgroup with no honest leaf", () => {
    const { items } = buildFeed(
      map({ MZZODD01: entry("Odd Thing", { group: "Mixed Implements", subgroup: "Sleds" }) }),
      { verifiedOnly: false },
    );
    const odd = items.find((i) => i.id === "MZZODD01");
    if (odd) expect(odd.googleProductCategory).toBe("990");
  });
});

describe("titles", () => {
  const unit = { brand: "MK", name: "Change Plates", slug: "change-plates" } as never;

  it("reads the way a shopper types: brand, product, size", () => {
    expect(feedTitle(unit, "1kg")).toBe("MasterKraft Change Plates 1kg");
  });

  it("uses the name the landing page shows, not the ERP's", () => {
    // The page renders the snapshot's product when there is one, so a feed that
    // advertises the ERP's name sends the shopper somewhere that looks like a
    // different product. The real case is MBRPMI01: "Mini Bands" in the ERP,
    // "Micro Bands (Pack of 4)" on the page.
    const withPage = { ...(unit as object), wooSlug: "change-plates" } as never;
    expect(feedTitle(withPage, "1kg")).toBe("MasterKraft Fractional Change Plates 1kg");
  });

  it("keeps the size when the name has to be trimmed", () => {
    const long = { brand: "MK", name: "X".repeat(200), slug: "x" } as never;
    const title = feedTitle(long, "25kg");
    expect(title.length).toBeLessThanOrEqual(150);
    expect(title.endsWith("25kg")).toBe(true);
  });
});

describe("serialising", () => {
  it("escapes a name that would otherwise break the document", () => {
    const xml = feedToXml([
      {
        id: "M1",
        title: 'Rope & Band Rack <"small">',
        description: "x",
        link: "https://masterkraft.com/product/x",
        imageLink: "https://cdn.example/x.jpg",
        price: feedPrice(60),
        mpn: "M1",
        availability: "in_stock",
        condition: "new",
        googleProductCategory: "Sporting Goods > Exercise & Fitness",
        productType: "Equipment Storage",
        customLabel0: "freight-verified",
        customLabel1: "under-100",
      },
    ]);
    expect(xml).toContain("Rope &amp; Band Rack &lt;&quot;small&quot;&gt;");
    expect(xml).not.toContain('<"small">');
  });
});

describe("campaign labels", () => {
  it("bands each item by its own price", () => {
    expect([99.99, 100, 499, 500, 1999, 2000].map(priceBand)).toEqual([
      "under-100", "100-499", "100-499", "500-1999", "500-1999", "2000-plus",
    ]);
    const xml = feedToXml(buildFeed(map()).items);
    expect(xml).toContain("<g:custom_label_1>under-100</g:custom_label_1>");
  });

  it("tags a parcel as a parcel and a pallet item as freight", () => {
    const rack = entry("Big Rack", { group: "Rigs & Racks", subgroup: "Squat & Power Racks", price: 2500, weightKg: 60, widthCm: 150, depthCm: 60, heightCm: 40 });
    const { items } = buildFeed(map({ MRRACK01: rack }));
    const label = Object.fromEntries(items.map((i) => [i.id, i.customLabel2]));
    expect(label.MWWPCP01).toBe("parcel");
    expect(label.MRRACK01).toBe("freight");
  });
});

describe("landed-price regions", () => {
  // MWWPCB01 won Melbourne only; MWWPCB03 lost in all three cities. Both are
  // sizes of an allowlisted unit, which is exactly the case the label exists for.
  const bumpers = () =>
    map({
      MWWPCB01: entry("Coloured Bumper Plates - 5kg", { price: 45 }),
      MWWPCB03: entry("Coloured Bumper Plates - 15kg", { price: 85 }),
    });

  it("labels a partial winner with the states it won", () => {
    const item = buildFeed(bumpers()).items.find((i) => i.id === "MWWPCB01");
    expect(item?.customLabel0).toBe("freight-verified");
    expect(item?.customLabel3).toBe("vic");
  });

  it("lists a size that lost everywhere for free, but not as advertisable", () => {
    const item = buildFeed(bumpers()).items.find((i) => i.id === "MWWPCB03");
    expect(item).toBeDefined();
    expect(item?.customLabel0).toBe("unverified");
    expect(item?.customLabel3).toBeUndefined();
  });

  it("writes the region into the XML", () => {
    expect(feedToXml(buildFeed(bumpers()).items)).toContain("<g:custom_label_3>vic</g:custom_label_3>");
  });
});

describe("range names that carry one of their own sizes", () => {
  const sizes = ["7ft Chrome (1000Lb Capacity)", "15kg (1500Lb Capacity)", "20kg (2000Lb Capacity)"];

  it("drops a trailing size that belongs to the range", () => {
    expect(withoutSizeSuffix("Olympic Barbell - 7ft Chrome (1000Lb Capacity)", sizes)).toBe("Olympic Barbell");
    expect(withoutSizeSuffix("Group Fitness Barbell Set - 17.5kg", ["17.5kg", "37.5kg"])).toBe("Group Fitness Barbell Set");
  });

  it("ignores spacing and case differences between the name and the size label", () => {
    expect(withoutSizeSuffix("Olympic Barbell - 15KG  (1500lb capacity)", sizes)).toBe("Olympic Barbell");
  });

  it("leaves a suffix alone when it is not one of the range's sizes", () => {
    expect(withoutSizeSuffix("Dead Ball - Iron Sand", ["9kg", "12kg"])).toBe("Dead Ball - Iron Sand");
    expect(withoutSizeSuffix("Rope & Band Rack (Small)", ["Small"])).toBe("Rope & Band Rack (Small)");
  });
});


describe("promotion label", () => {
  it("carries the promotion list as custom_label_4 on the feed's own items", () => {
    const { items } = buildFeed(map(), { promotion: { MWWPCP01: "ads-vic" } });
    const label = Object.fromEntries(items.map((i) => [i.id, i.customLabel4]));
    expect(label.MWWPCP01).toBe("ads-vic");
    expect(label.MWWPCP02).toBeUndefined();
    const xml = feedToXml(items);
    expect(xml).toContain("<g:custom_label_4>ads-vic</g:custom_label_4>");
    expect(xml.match(/custom_label_4/g)).toHaveLength(2);
  });
});

// Meta's Commerce Manager reads the same file but has no "backorder": it shows
// those codes as out of stock and they cannot be tagged on Instagram.
describe("meta channel", () => {
  it("maps Google availability to Meta's words", () => {
    expect(channelAvailability("backorder", "meta")).toBe("available for order");
    expect(channelAvailability("in_stock", "meta")).toBe("in stock");
    expect(channelAvailability("backorder", "google")).toBe("backorder");
  });

  it("writes no backorder into the Meta XML and leaves Google's alone", () => {
    const items = buildFeed(
      map({ MWWPCP02: entry("Change Plates - 1kg", { stock: 0, stockChina: 40 }) }),
    ).items;
    expect(feedToXml(items)).toContain("<g:availability>backorder</g:availability>");
    expect(feedToXml(items, new Date(), "meta")).toContain(
      "<g:availability>available for order</g:availability>",
    );
    const meta = feedToXml(items, new Date(), "meta");
    expect(meta).not.toContain("<g:availability>backorder</g:availability>");
    expect(meta).not.toContain("<g:availability>in_stock</g:availability>");
    const google = feedToXml(items);
    expect(google).not.toContain("available for order");
  });
});

// Instagram shows a range as one product with a size picker only when the sizes
// share an item_group_id. Google must still never see one.
describe("meta size grouping", () => {
  it("groups a range's sizes for Meta and not for Google", () => {
    const items = buildFeed(map()).items;
    const ranged = items.filter((i) => i.itemGroupId);
    expect(ranged.length).toBeGreaterThan(0);
    const meta = feedToXml(items, new Date(), "meta");
    expect(meta).toContain(`<g:item_group_id>${ranged[0].itemGroupId}</g:item_group_id>`);
    expect(meta).toContain(`<g:size>`);
    const google = feedToXml(items);
    expect(google).not.toContain("item_group_id");
    expect(google).not.toContain("<g:size>");
  });
});
