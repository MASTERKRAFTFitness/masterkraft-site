import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearFreightCache, freightCacheStats } from "@/lib/freight-cache";
import {
  collectionAddress,
  enabledCarriers,
  isOversize,
  cartonsContradict,
  isPlausibleCarton,
  itemsToParcels,
  marginPercent,
  maxAutoQuote,
  oversizeSkus,
  partitionConsignments,
  pricesIncludeGst,
  quoteFreight,
  selectOptions,
  stackIdentical,
  cheaperPacking,
  type FreightItem,
  type FreightOption,
  type Parcel,
} from "@/lib/freight";

// A carton Australia Post will actually carry: under 22kg, under 105cm, under
// 0.25 cubic metres.
const item = (over: Partial<FreightItem> = {}): FreightItem => ({
  sku: "MBASADJ",
  name: "Group Fitness Step",
  quantity: 1,
  weightKg: 18,
  lengthCm: 45,
  widthCm: 45,
  heightCm: 37,
  ...over,
});

// A real product that is pallet freight, not a parcel: 224cm long.
const barbell = (over: Partial<FreightItem> = {}): FreightItem => ({
  sku: "MWBBOL04",
  name: "Olympic Barbell 20kg",
  quantity: 1,
  weightKg: 21,
  lengthCm: 224,
  widthCm: 8,
  heightCm: 8,
  ...over,
});

const opt = (over: Partial<FreightOption> = {}): FreightOption => ({
  id: "A",
  carrier: "Australia Post",
  service: "Parcel Post",
  serviceLevel: "standard",
  price: 100,
  ...over,
});

// The quote cache is module-level state shared by every test in this file.
// Without clearing it between tests, a quote from one is served to the next and
// the mocked carriers below look as though they are being ignored.
beforeEach(clearFreightCache);

describe("cart to parcels", () => {
  // Each product carries its OWN carton, so 3 steps are 3 cartons rather than
  // one impossible box.
  it("emits one parcel per unit", () => {
    const { parcels, missing } = itemsToParcels([item({ quantity: 3 })]);
    expect(parcels).toHaveLength(3);
    expect(missing).toEqual([]);
    expect(parcels[0]).toEqual({ weight: 18, length: 45, width: 45, height: 37 });
  });

  // Never under-declare a carton: the API takes integer cm.
  it("rounds dimensions up", () => {
    const { parcels } = itemsToParcels([item({ lengthCm: 44.5, widthCm: 44.5, heightCm: 36.5 })]);
    expect(parcels[0]).toMatchObject({ length: 45, width: 45, height: 37 });
  });

  it("reports items with no usable carton data instead of guessing", () => {
    const { parcels, missing } = itemsToParcels([
      item(),
      item({ sku: "SCRWAR04", lengthCm: 0, widthCm: 0, heightCm: 0 }), // C2 erg: weight, no dims
      item({ sku: "MMDBRH-GROUP", weightKg: 0, lengthCm: 0, widthCm: 0, heightCm: 0 }), // bundle
    ]);
    expect(parcels).toHaveLength(1);
    expect(missing).toEqual(["SCRWAR04", "MMDBRH-GROUP"]);
  });
});

// Two thirds of this catalogue is pallet freight. Recognising that BEFORE
// calling the API is the difference between an honest "calculated on quote" and
// a rejected request the customer sees as an error.
describe("what Australia Post will not carry", () => {
  it("rejects a carton over 22kg", () => {
    expect(isOversize({ weight: 35, length: 40, width: 40, height: 40 })).toBe(true);
  });

  it("rejects a carton longer than 105cm", () => {
    expect(isOversize({ weight: 21, length: 224, width: 8, height: 8 })).toBe(true);
  });

  it("rejects a carton over 0.25 cubic metres", () => {
    // 100 x 60 x 60 = 0.36 m3, inside every other limit.
    expect(isOversize({ weight: 10, length: 100, width: 60, height: 60 })).toBe(true);
  });

  it("accepts a carton inside all three limits", () => {
    expect(isOversize({ weight: 18, length: 45, width: 45, height: 37 })).toBe(false);
  });

  it("names the offending SKUs so the cart can explain itself", () => {
    expect(oversizeSkus([item(), barbell()])).toEqual(["MWBBOL04"]);
  });
});

describe("which services the customer sees", () => {
  it("shows the cheapest, then each service quicker than everything cheaper", () => {
    const picked = selectOptions([
      opt({ id: "std", price: 100, daysTo: 5 }),
      opt({ id: "exp", price: 180, daysTo: 1 }),
      opt({ id: "mid", price: 140, daysTo: 3 }),
    ]);
    expect(picked.map((o) => o.id)).toEqual(["std", "mid", "exp"]);
  });

  // Real quotes from the preview, 2 Dec: 4 x 1.5kg plates to Dural and a 5kg
  // plate to Townsville. A dearer carrier that is no quicker is left off.
  it("drops a dearer option that is no quicker, whatever the carrier", () => {
    const dural = selectOptions([
      opt({ id: "cp", carrier: "CouriersPlease", price: 38.41, daysFrom: 1, daysTo: 3 }),
      opt({ id: "ap", carrier: "Australia Post", price: 46.92 }),
      opt({ id: "ups", carrier: "UPS", price: 95.12, daysFrom: 4, daysTo: 4 }),
    ]);
    expect(dural.map((o) => o.id)).toEqual(["cp", "ap"]);
    const townsville = selectOptions([
      opt({ id: "ap", price: 35.02, daysFrom: 2, daysTo: 6 }),
      opt({ id: "tnt", carrier: "TNT", price: 49.85, daysFrom: 1, daysTo: 3 }),
      opt({ id: "aramex", carrier: "Aramex", price: 66.15, daysFrom: 2, daysTo: 5 }),
      opt({ id: "allied", carrier: "Allied Express", price: 81.07, daysFrom: 3, daysTo: 7 }),
    ]);
    expect(townsville.map((o) => o.id)).toEqual(["ap", "tnt"]);
  });

  it("offers each step up in speed, up to four", () => {
    const perth = selectOptions([
      opt({ id: "cp", carrier: "CouriersPlease", price: 116.61, daysTo: 7 }),
      opt({ id: "parcel", price: 125.24, daysTo: 6 }),
      opt({ id: "express", price: 284.85, daysTo: 3 }),
      opt({ id: "ups", carrier: "UPS", price: 342.16, daysTo: 1 }),
    ]);
    expect(perth.map((o) => o.id)).toEqual(["cp", "parcel", "express", "ups"]);
  });

  it("never offers more than four", () => {
    const many = [1, 2, 3, 4, 5, 6].map((n) => opt({ id: `c${n}`, price: 10 * n, daysTo: 10 - n }));
    expect(selectOptions(many).map((o) => o.id)).toEqual(["c1", "c2", "c3", "c4"]);
  });

  // Nothing is faster, so a second line would just be a more expensive way to
  // wait the same time.
  it("shows one option when nothing is quicker", () => {
    const picked = selectOptions([
      opt({ id: "std", price: 100, daysTo: 3 }),
      opt({ id: "pricey", price: 200, daysTo: 4 }),
    ]);
    expect(picked.map((o) => o.id)).toEqual(["std"]);
  });

  it("copes with a single service or none", () => {
    expect(selectOptions([opt({ id: "only" })]).map((o) => o.id)).toEqual(["only"]);
    expect(selectOptions([])).toEqual([]);
  });
});

describe("configuration", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("defaults the handling margin to 15%", () => {
    delete process.env.FREIGHT_MARGIN_PERCENT;
    expect(marginPercent()).toBe(15);
  });

  it("lets the margin be changed without a code edit", () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    expect(marginPercent()).toBe(0);
    process.env.FREIGHT_MARGIN_PERCENT = "22.5";
    expect(marginPercent()).toBe(22.5);
  });

  it("ignores a nonsense margin rather than charging a negative one", () => {
    process.env.FREIGHT_MARGIN_PERCENT = "not-a-number";
    expect(marginPercent()).toBe(15);
    process.env.FREIGHT_MARGIN_PERCENT = "-10";
    expect(marginPercent()).toBe(15);
  });

  it("defaults the bulky margin to 20%, set separately from the parcel one", () => {
    delete process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT;
    process.env.FREIGHT_MARGIN_PERCENT = "15";
    expect(marginPercent(true)).toBe(20);
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "25";
    expect(marginPercent(true)).toBe(25);
    expect(marginPercent()).toBe(15);
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "-5";
    expect(marginPercent(true)).toBe(20);
  });

  // AusPost publish GST-inclusive retail prices, so the default must be "already
  // included". The escape hatch exists in case this account's rates differ.
  it("treats carrier prices as GST-inclusive unless told otherwise", () => {
    delete process.env.AUSPOST_PRICES_INCLUDE_GST;
    expect(pricesIncludeGst()).toBe(true);
    process.env.AUSPOST_PRICES_INCLUDE_GST = "false";
    expect(pricesIncludeGst()).toBe(false);
  });

  it("has no collection address until one is configured", () => {
    delete process.env.FREIGHT_COLLECTION_POSTCODE;
    delete process.env.FREIGHT_COLLECTION_CITY;
    expect(collectionAddress()).toBeNull();
  });
});

const delivery = { city: "Geelong", state: "VIC", postcode: "3220", country: "Australia" };

describe("failing soft", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env = { ...saved };
    // These cover Australia Post on its own. The two-carrier behaviour has its
    // own suite below.
    delete process.env.EASYSHIP_API_TOKEN;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  // The whole point: no key, missing cartons, pallet freight or a dead API must
  // never produce "Free". Heavy goods, and free freight is a promise we cannot keep.
  it("reports not_configured when neither carrier has credentials", async () => {
    delete process.env.AUSPOST_API_KEY;
    delete process.env.EASYSHIP_API_TOKEN;
    const q = await quoteFreight([item()], delivery);
    expect(q).toEqual({ ok: false, reason: "not_configured" });
  });

  it("fails the whole cart when any item lacks carton data", async () => {
    process.env.AUSPOST_API_KEY = "test-key";
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    const q = await quoteFreight([item(), item({ sku: "SCRWAR04", lengthCm: 0 })], delivery);
    expect(q).toMatchObject({ ok: false, reason: "incomplete_dimensions", missing: ["SCRWAR04"] });
  });

  // Sent to the quote flow WITHOUT calling the API: PAC would only reject it.
  it("sends pallet freight to the quote flow instead of to the API", async () => {
    process.env.AUSPOST_API_KEY = "test-key";
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;
    const q = await quoteFreight([item(), barbell()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "oversize", oversize: ["MWBBOL04"] });
    expect(called).toBe(false);
  });
});

describe("what the customer is actually charged", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let calls: string[] = [];

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    delete process.env.EASYSHIP_API_TOKEN;
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_COLLECTION_STATE = "VIC";
    calls = [];
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
  });

  /** Reply with the PAC service-list shape, one body per call in order. */
  const reply = (...bodies: unknown[]) => {
    let i = 0;
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      const body = bodies[Math.min(i++, bodies.length - 1)];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
  };

  const pac = (services: { code: string; name: string; price: string }[]) => ({
    services: { service: services },
  });

  it("applies the handling margin and does not add GST to a retail rate", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "15";
    reply(pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }]));
    const q = await quoteFreight([item()], delivery);
    expect(q).toMatchObject({ ok: true });
    // 20.00 + 15% = 23.00, and GST is already in the carrier's figure.
    if (q.ok) expect(q.options[0].price).toBe(23);
  });

  it("adds GST when the account is told rates exclude it", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    process.env.AUSPOST_PRICES_INCLUDE_GST = "false";
    reply(pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }]));
    const q = await quoteFreight([item()], delivery);
    if (q.ok) expect(q.options[0].price).toBe(22);
  });

  it("sends the despatch postcode as the origin", async () => {
    reply(pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }]));
    await quoteFreight([item()], delivery);
    expect(calls[0]).toContain("from_postcode=3074");
    expect(calls[0]).toContain("to_postcode=3220");
  });

  // PAC prices one parcel per call, so identical cartons are priced once and
  // multiplied rather than costing an API call each.
  it("prices identical cartons once and multiplies", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    reply(pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }]));
    const q = await quoteFreight([item({ quantity: 3 })], delivery);
    expect(calls).toHaveLength(1);
    if (q.ok) expect(q.options[0].price).toBe(60);
  });

  // The whole consignment has to travel somehow, so a service only one carton
  // can use is not a service we can sell.
  it("offers only services every carton can travel on", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    reply(
      pac([
        { code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" },
        { code: "AUS_PARCEL_EXPRESS", name: "Express Post", price: "30.00" },
      ]),
      pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "25.00" }])
    );
    const q = await quoteFreight([item(), item({ sku: "OTHER", weightKg: 5 })], delivery);
    expect(q.ok).toBe(true);
    if (q.ok) {
      expect(q.options.map((o) => o.id)).toEqual(["auspost:AUS_PARCEL_REGULAR"]);
      expect(q.options[0].price).toBe(45);
    }
  });

  it("returns the cheapest and the fastest, priced", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    reply(
      pac([
        { code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" },
        { code: "AUS_PARCEL_EXPRESS", name: "Express Post", price: "30.00" },
      ])
    );
    const q = await quoteFreight([item()], delivery);
    if (q.ok)
      expect(q.options.map((o) => o.id)).toEqual([
        "auspost:AUS_PARCEL_REGULAR",
        "auspost:AUS_PARCEL_EXPRESS",
      ]);
  });

  // PAC collapses a single service to an object rather than a one-item array.
  it("copes with a single service returned as an object", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    reply({ services: { service: { code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" } } });
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(true);
    if (q.ok) expect(q.options[0].price).toBe(20);
  });

  it("treats an API error as unquotable, not as free freight", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { errorMessage: "Length exceeds maximum" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const q = await quoteFreight([item()], delivery);
    // The detail names the carrier, because with two of them "it failed" is not
    // enough to act on.
    expect(q).toMatchObject({
      ok: false,
      reason: "error",
      detail: "Australia Post: Length exceeds maximum",
    });
  });

  it("treats an empty service list as unquotable", async () => {
    reply({ services: { service: [] } });
    const q = await quoteFreight([item()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "no_services" });
  });

  it("survives the API being unreachable", async () => {
    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    const q = await quoteFreight([item()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "error" });
  });

  // A 40-carton order is a pallet job. Cap the fan-out rather than firing 40
  // requests mid-checkout.
  it("sends an unreasonable number of cartons to the quote flow", async () => {
    reply(pac([{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }]));
    const q = await quoteFreight([item({ quantity: 40 })], delivery);
    expect(q).toMatchObject({ ok: false, reason: "too_many_parcels" });
  });
});

// The point of having two carriers: they win opposite ends of this catalogue, so
// the cheapest answer depends on the carton and the lane. Australia Post is flat
// and unbeatable on small parcels; Easyship is far cheaper on heavy ones, on long
// lanes, and is the only one that carries the bulky 58% at all.
describe("two carriers, priced against each other", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let hits: string[] = [];

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    process.env.EASYSHIP_API_TOKEN = "test-token";
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_COLLECTION_STATE = "VIC";
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "0";
    hits = [];
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
  });

  /** Route the mock by URL, so each carrier can be given its own answer. */
  const carriers = (opts: { auspost?: unknown | Error; easyship?: unknown | Error }) => {
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      hits.push(u);
      const which = u.includes("easyship") ? opts.easyship : opts.auspost;
      if (which instanceof Error) throw which;
      return new Response(JSON.stringify(which ?? {}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
  };

  const pac = (price: string, code = "AUS_PARCEL_REGULAR", name = "Parcel Post") => ({
    services: { service: [{ code, name, price }] },
  });
  const es = (charge: number, name = "TNT - Road Express", days = [1, 3]) => ({
    rates: [
      {
        total_charge: charge,
        courier_service: { id: "uuid-tnt-road", name },
        min_delivery_time: days[0],
        max_delivery_time: days[1],
      },
    ],
  });

  const calledAusPost = () => hits.some((u) => u.includes("auspost"));
  const calledEasyship = () => hits.some((u) => u.includes("easyship"));

  it("asks both at once and sells whichever is cheaper", async () => {
    carriers({ auspost: pac("20.00"), easyship: es(15) });
    const q = await quoteFreight([item()], delivery);
    expect(calledAusPost()).toBe(true);
    expect(calledEasyship()).toBe(true);
    expect(q.ok).toBe(true);
    if (q.ok) {
      expect(q.options[0].price).toBe(15);
      expect(q.options[0].carrier).toBe("TNT");
    }
  });

  // The flat national satchel rate is the case Easyship cannot beat, and the
  // router has to be willing to return Australia Post to prove it is comparing
  // rather than preferring.
  it("sells Australia Post when it is the cheaper of the two", async () => {
    carriers({ auspost: pac("10.20"), easyship: es(17.7) });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) {
      expect(q.options[0].carrier).toBe("Australia Post");
      expect(q.options[0].price).toBe(10.2);
    }
  });

  // 107 products are over the parcel limits. PAC would reject them, so asking is
  // a wasted call and a slower checkout - but the cart is no longer unquotable.
  it("gives an over-limit carton to Easyship alone, without calling PAC", async () => {
    carriers({ easyship: es(619.96) });
    const q = await quoteFreight([barbell()], delivery);
    expect(calledAusPost()).toBe(false);
    expect(calledEasyship()).toBe(true);
    expect(q.ok).toBe(true);
    if (q.ok) expect(q.options[0].price).toBe(619.96);
  });

  it("still quotes when one carrier breaks", async () => {
    carriers({ auspost: new Error("ECONNREFUSED"), easyship: es(15) });
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(true);
    if (q.ok) expect(q.options[0].price).toBe(15);
  });

  // Both down is the one case that must still never say "Free".
  it("fails soft when both carriers break", async () => {
    carriers({ auspost: new Error("ECONNREFUSED"), easyship: new Error("ECONNREFUSED") });
    const q = await quoteFreight([item()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "error" });
  });

  // An over-limit cart with no second carrier configured is the OLD behaviour,
  // and it has to survive: that is what the checkout turns into "ships as freight".
  it("still reports oversize when Easyship is not configured", async () => {
    delete process.env.EASYSHIP_API_TOKEN;
    carriers({});
    const q = await quoteFreight([barbell()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "oversize", oversize: ["MWBBOL04"] });
  });

  // Ids travel to the browser and come back to be re-priced when the card is
  // charged. Two carriers means they must not collide.
  it("namespaces option ids by carrier", async () => {
    carriers({ auspost: pac("10.00"), easyship: es(30, "TNT - Overnight", [1, 1]) });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) {
      expect(q.options.map((o) => o.id)).toEqual(["auspost:AUS_PARCEL_REGULAR", "easyship:uuid-tnt-road"]);
    }
  });

  it("shows the courier, not the reseller we buy through", async () => {
    carriers({ auspost: new Error("x"), easyship: es(15, "CouriersPlease - Multi Box STD") });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) {
      expect(q.options[0].carrier).toBe("CouriersPlease");
      expect(q.options[0].service).toBe("Multi Box STD");
    }
  });

  // Easyship quotes GST-inclusive on this account. Adding GST again would
  // overcharge; assuming it when it is absent would undercharge by 10%.
  it("does not add GST to an Easyship rate that already includes it", async () => {
    carriers({ auspost: new Error("x"), easyship: es(100) });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) expect(q.options[0].price).toBe(100);
  });

  it("adds GST to an Easyship rate when told the account excludes it", async () => {
    process.env.EASYSHIP_PRICES_INCLUDE_GST = "false";
    carriers({ auspost: new Error("x"), easyship: es(100) });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) expect(q.options[0].price).toBe(110);
  });

  it("applies the handling margin to Easyship too", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "15";
    carriers({ auspost: new Error("x"), easyship: es(100) });
    const q = await quoteFreight([item()], delivery);
    if (q.ok) expect(q.options[0].price).toBe(115);
  });

  it("charges the bulky margin on a bulky consignment only", async () => {
    process.env.FREIGHT_MARGIN_PERCENT = "15";
    delete process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT;
    carriers({ easyship: es(100) });
    const bulky = await quoteFreight([barbell()], delivery);
    if (bulky.ok) expect(bulky.options[0].price).toBe(120);
    expect(bulky.ok).toBe(true);
  });

  // Easyship prices a whole consignment in one request, which is the latency win
  // the bulky brief asked carriers for. PAC needs one call per carton shape.
  it("prices a multi-carton cart in a single Easyship call", async () => {
    carriers({ auspost: pac("20.00"), easyship: es(90) });
    await quoteFreight([item({ quantity: 3 })], delivery);
    expect(hits.filter((u) => u.includes("easyship"))).toHaveLength(1);
  });
});

// The cache is not just a cost control. It is what makes the price SHOWN and the
// price CHARGED the same number, because both come out of one carrier answer.
describe("caching the carrier answer", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let calls = 0;

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    delete process.env.EASYSHIP_API_TOKEN;
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    clearFreightCache();
    calls = 0;
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
    clearFreightCache();
  });

  /** Each call returns a DIFFERENT price, so a second live call is visible. */
  const drifting = () => {
    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          services: {
            service: [{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: String(10 * calls) }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;
  };

  // THE POINT. The checkout quotes to display, payment-intent quotes again to
  // charge. Against a carrier whose rate drifts, that is a 409 after the card is
  // captured. One cached answer serves both.
  it("charges what it displayed, even against a carrier that drifts", async () => {
    drifting();
    const shown = await quoteFreight([item()], delivery);
    const charged = await quoteFreight([item()], delivery);
    expect(calls).toBe(1);
    expect(shown.ok && charged.ok).toBe(true);
    if (shown.ok && charged.ok) expect(charged.options[0].price).toBe(shown.options[0].price);
  });

  it("does not re-ask the carrier for a cart it has already priced", async () => {
    drifting();
    await quoteFreight([item()], delivery);
    await quoteFreight([item()], delivery);
    await quoteFreight([item()], delivery);
    expect(calls).toBe(1);
    expect(freightCacheStats().hits).toBe(2);
  });

  // Same boxes, different order: still the same consignment and the same price.
  it("treats a reordered cart as the same consignment", async () => {
    drifting();
    const a = item({ sku: "A", weightKg: 5 });
    const b = item({ sku: "B", weightKg: 9 });
    await quoteFreight([a, b], delivery);
    // Two distinct cartons cost two PAC calls on the way in. What matters is
    // that asking again in the other order costs nothing.
    const afterFirst = calls;
    await quoteFreight([b, a], delivery);
    expect(calls).toBe(afterFirst);
  });

  it("asks again for a different destination", async () => {
    drifting();
    await quoteFreight([item()], delivery);
    await quoteFreight([item()], { ...delivery, postcode: "6000", city: "Perth" });
    expect(calls).toBe(2);
  });

  it("asks again for a different cart", async () => {
    drifting();
    await quoteFreight([item()], delivery);
    await quoteFreight([item({ weightKg: 3 })], delivery);
    expect(calls).toBe(2);
  });

  // The street arrives after the suburb during checkout. Keying on it would miss
  // the cache on every keystroke and burn the metered calls this exists to save.
  it("ignores the street line, which does not change a rate", async () => {
    drifting();
    await quoteFreight([item()], delivery);
    await quoteFreight([item()], { ...delivery, line1: "12 Example St" });
    expect(calls).toBe(1);
  });

  // A cached price that outlived a margin change would be charged.
  it("does not serve a price across a margin change", async () => {
    drifting();
    const before = await quoteFreight([item()], delivery);
    process.env.FREIGHT_MARGIN_PERCENT = "15";
    const after = await quoteFreight([item()], delivery);
    expect(calls).toBe(2);
    if (before.ok && after.ok) expect(after.options[0].price).not.toBe(before.options[0].price);
  });

  it("can be switched off entirely", async () => {
    process.env.FREIGHT_CACHE_TTL_SECONDS = "0";
    drifting();
    await quoteFreight([item()], delivery);
    await quoteFreight([item()], delivery);
    expect(calls).toBe(2);
  });

  // A carrier over its quota stays over it. Re-asking on every keystroke burns
  // the allowance that caused the problem in the first place.
  it("remembers a failure briefly rather than hammering a dead carrier", async () => {
    globalThis.fetch = (async () => {
      calls++;
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const a = await quoteFreight([item()], delivery);
    const b = await quoteFreight([item()], delivery);
    expect(a).toMatchObject({ ok: false, reason: "error" });
    expect(b).toMatchObject({ ok: false, reason: "error" });
    expect(calls).toBe(1);
  });

  // Config-dependent and instant to recompute. Caching it would keep freight
  // switched off after the credentials arrived.
  it("never caches not_configured", async () => {
    delete process.env.AUSPOST_API_KEY;
    expect(await quoteFreight([item()], delivery)).toMatchObject({ reason: "not_configured" });
    process.env.AUSPOST_API_KEY = "test-key";
    drifting();
    expect((await quoteFreight([item()], delivery)).ok).toBe(true);
  });
});

// Bulky freight is priced on volume, and this catalogue is large, light and
// mostly air: 38 of 107 bulky products bill on volume at a mean 1.41x, and a
// 16kg medicine ball rack bills as 175kg. The ceiling lets the ones that price
// sensibly sell by card and sends the rest to a human.
describe("the ceiling on what we will quote online", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    delete process.env.EASYSHIP_API_TOKEN;
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "0";
    clearFreightCache();
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
    clearFreightCache();
  });

  const priced = (...services: { code: string; name: string; price: string }[]) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ services: { service: services } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
  };

  // Unset must mean "no cap". A new build must never start refusing quotes
  // because someone forgot to configure something.
  it("is off unless configured", () => {
    delete process.env.FREIGHT_MAX_AUTO_QUOTE;
    expect(maxAutoQuote()).toBe(0);
    process.env.FREIGHT_MAX_AUTO_QUOTE = "250";
    expect(maxAutoQuote()).toBe(250);
  });

  it("ignores a nonsense value rather than capping at zero", () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "not-a-number";
    expect(maxAutoQuote()).toBe(0);
    process.env.FREIGHT_MAX_AUTO_QUOTE = "-50";
    expect(maxAutoQuote()).toBe(0);
  });

  it("sells a delivery that comes in under the cap", async () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "250";
    priced({ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "120.00" });
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(true);
    if (q.ok) expect(q.options[0].price).toBe(120);
  });

  it("sends a delivery over the cap to the quote flow", async () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "250";
    priced({ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "446.58" });
    const q = await quoteFreight([item()], delivery);
    expect(q).toMatchObject({ ok: false, reason: "too_expensive" });
    if (!q.ok) expect(q.detail).toContain("446.58");
  });

  // The cap filters BEFORE selectOptions, so an over-ceiling express service is
  // never offered as the "faster" second line either.
  it("never offers a service that is over the cap", async () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "250";
    priced(
      { code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "120.00" },
      { code: "AUS_PARCEL_EXPRESS", name: "Express Post", price: "900.00" }
    );
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(true);
    if (q.ok) {
      expect(q.options.map((o) => o.price)).toEqual([120]);
      expect(q.options.every((o) => o.price <= 250)).toBe(true);
    }
  });

  it("charges what it can carry when nothing is capped", async () => {
    delete process.env.FREIGHT_MAX_AUTO_QUOTE;
    priced({ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "446.58" });
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(true);
  });

  // The cap is part of the cache key. Without that, raising it would keep
  // serving the refusal that the old value produced.
  it("does not serve a refusal across a change to the cap", async () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "100";
    priced({ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "300.00" });
    expect(await quoteFreight([item()], delivery)).toMatchObject({ reason: "too_expensive" });
    process.env.FREIGHT_MAX_AUTO_QUOTE = "500";
    expect((await quoteFreight([item()], delivery)).ok).toBe(true);
  });

  // Still never "Free". Too expensive to sell online is not too cheap to charge.
  it("is a refusal, not a zero", async () => {
    process.env.FREIGHT_MAX_AUTO_QUOTE = "10";
    priced({ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "446.58" });
    const q = await quoteFreight([item()], delivery);
    expect(q.ok).toBe(false);
    if (!q.ok) expect(q.reason).not.toBe("no_services");
  });
});

// Michael's call, 2026-09-06: everything through Easyship, for one dispatch
// workflow, one label source and one tracking feed. Made configuration rather
// than a deletion so the measured-best setup is one variable away.
describe("choosing which carriers to ask", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let hits: string[] = [];

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    process.env.EASYSHIP_API_TOKEN = "test-token";
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "0";
    hits = [];
    clearFreightCache();
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      hits.push(u);
      const body = u.includes("easyship")
        ? { rates: [{ total_charge: 30, courier_service: { id: "es1", name: "TNT - Road Express" } }] }
        : { services: { service: [{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price: "20.00" }] } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
    clearFreightCache();
  });

  const asked = (who: string) => hits.some((u) => u.includes(who));

  // Unset must keep both. Nothing should change carrier behaviour because a
  // variable was forgotten.
  it("asks both when unconfigured", async () => {
    delete process.env.FREIGHT_CARRIERS;
    expect([...enabledCarriers()].sort()).toEqual(["auspost", "easyship"]);
    await quoteFreight([item()], delivery);
    expect(asked("auspost")).toBe(true);
    expect(asked("easyship")).toBe(true);
  });

  it("routes everything through Easyship when told to", async () => {
    process.env.FREIGHT_CARRIERS = "easyship";
    const q = await quoteFreight([item()], delivery);
    expect(asked("auspost")).toBe(false);
    expect(asked("easyship")).toBe(true);
    // Easyship's $30 wins by default, even though Australia Post would have
    // quoted $20. That is the cost of the decision, asserted rather than implied.
    if (q.ok) expect(q.options[0].price).toBe(30);
  });

  it("can be pointed at Australia Post alone", async () => {
    process.env.FREIGHT_CARRIERS = "auspost";
    const q = await quoteFreight([item()], delivery);
    expect(asked("easyship")).toBe(false);
    if (q.ok) expect(q.options[0].price).toBe(20);
  });

  // With Easyship the only carrier, an over-limit carton is its problem alone -
  // and it can actually carry it, which Australia Post never could.
  it("still prices a bulky cart with Easyship alone", async () => {
    process.env.FREIGHT_CARRIERS = "easyship";
    const q = await quoteFreight([barbell()], delivery);
    expect(q.ok).toBe(true);
    expect(asked("auspost")).toBe(false);
  });

  // Australia Post alone cannot carry it, so it goes where it went before any
  // of this existed.
  it("sends a bulky cart to the quote flow with Australia Post alone", async () => {
    process.env.FREIGHT_CARRIERS = "auspost";
    expect(await quoteFreight([barbell()], delivery)).toMatchObject({
      ok: false,
      reason: "oversize",
    });
  });

  // Freight must not read as "on" when the allowlist leaves nobody to ask.
  it("is not configured when the allowlist excludes every carrier", async () => {
    process.env.FREIGHT_CARRIERS = "auspost";
    delete process.env.AUSPOST_API_KEY;
    expect(await quoteFreight([item()], delivery)).toEqual({
      ok: false,
      reason: "not_configured",
    });
  });

  // The allowlist changes the answer, so a cached price must not outlive it.
  it("does not serve a price across a change of carrier", async () => {
    process.env.FREIGHT_CARRIERS = "auspost";
    const a = await quoteFreight([item()], delivery);
    process.env.FREIGHT_CARRIERS = "easyship";
    const b = await quoteFreight([item()], delivery);
    if (a.ok && b.ok) expect(b.options[0].price).not.toBe(a.options[0].price);
  });
});

// Forty sellable products carry cartons recorded in millimetres in a centimetre
// field. A quote must never be built from a number nobody believes.
describe("cartons that could not be real", () => {
  it("accepts an ordinary box", () => {
    expect(isPlausibleCarton({ weight: 18, length: 45, width: 45, height: 37 })).toBe(true);
  });

  // The real record: a 12-inch foam plyo box, 850 x 1000 x 305, which is 259
  // cubic metres and prices as a four-tonne consignment.
  it("rejects millimetres typed into a centimetre field", () => {
    expect(isPlausibleCarton({ weight: 13, length: 850, width: 1000, height: 305 })).toBe(false);
    // An 8kg kettlebell recorded 220 x 220 x 290.
    expect(isPlausibleCarton({ weight: 9, length: 220, width: 220, height: 290 })).toBe(false);
  });

  it("rejects a decimal point in the wrong place", () => {
    // SLLE2502 records a height of 0.001cm.
    expect(isPlausibleCarton({ weight: 1, length: 30, width: 30, height: 0.001 })).toBe(false);
  });

  // A 224cm barbell is long, not impossible. The line is data entry, not the
  // carrier's limits - isOversize decides what a carrier will take.
  it("accepts a genuinely long item", () => {
    expect(isPlausibleCarton({ weight: 21, length: 224, width: 8, height: 8 })).toBe(true);
    expect(isPlausibleCarton({ weight: 43, length: 200, width: 45, height: 45 })).toBe(true);
  });

  it("rejects something bigger than a pallet of pallets", () => {
    expect(isPlausibleCarton({ weight: 50, length: 400, width: 100, height: 100 })).toBe(false);
  });

  // THE 42. Every side inside the size bounds, so the size rule passed them and
  // the site quoted freight from them - a 41kg barbell declared as a box the
  // size of a paperback under-declares the consignment and we absorb the
  // carrier's correction.
  it("rejects a carton denser than any metal", () => {
    // MWBBFRU02: a 14kg fixed barbell recorded 10.54 x 1.63 x 1.63cm. 500,000 kg/m3.
    expect(isPlausibleCarton({ weight: 14, length: 10.54, width: 1.63, height: 1.63 })).toBe(false);
    // MWWLACC01: 1kg of collars recorded 4.5 x 1.1 x 1.1cm.
    expect(isPlausibleCarton({ weight: 1, length: 4.5, width: 1.1, height: 1.1 })).toBe(false);
  });

  // MWWPOPR01, the case that proved size was not enough: a 2kg weight plate
  // recorded 170 x 170 x 32cm. 0.92 cubic metres, so the size rule passed it -
  // but that is steel at 2.2 kg/m3, lighter than air.
  it("rejects a carton lighter than air", () => {
    expect(isPlausibleCarton({ weight: 2, length: 170, width: 170, height: 32 })).toBe(false);
  });

  // The bounds are wide because the first draft of them was not. "Outside
  // 100-8000 kg/m3" would have condemned both of these and rewritten a 2kg ankle
  // strap into a two-and-a-half-metre one.
  it("leaves a dense little box and a big light one alone", () => {
    // MWWLATT01: a 2kg ankle strap, 25 x 8.5 x 1cm - 9,412 kg/m3 and perfectly real.
    expect(isPlausibleCarton({ weight: 2, length: 25, width: 8.5, height: 1 })).toBe(true);
    // An inflated 55cm fitness ball is genuinely close to the floor.
    expect(isPlausibleCarton({ weight: 1.2, length: 55, width: 55, height: 55 })).toBe(true);
  });

  // Density needs a mass. Dimensions with no weight are ordinary in the
  // snapshot, and rejecting a box over a field nobody filled in would lose
  // cartons that quote perfectly well.
  it("has no opinion on density when the weight is missing", () => {
    expect(isPlausibleCarton({ weight: 0, length: 10.54, width: 1.63, height: 1.63 })).toBe(true);
    // The size rule still applies without a weight.
    expect(isPlausibleCarton({ weight: 0, length: 850, width: 1000, height: 305 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Two sources, one box. isPlausibleCarton judges a carton on its own; this asks
// whether a SECOND record of the same carton can be reconciled with the first.
// ---------------------------------------------------------------------------

describe("two records of the same carton", () => {
  // MWBBFUR03 and MWBBFUR05, the pair density could not catch. One axis short by
  // a factor of ten leaves a box of perfectly ordinary weight for its size.
  it("catches the axis that slipped by ten", () => {
    expect(
      cartonsContradict(
        { weight: 16, length: 11.6, width: 18.3, height: 18.3 },
        { weight: 16, length: 116, width: 18.3, height: 18.3 }
      )
    ).toBe(true);
    // Both of them are believable cartons taken on their own. That is the point.
    expect(isPlausibleCarton({ weight: 16, length: 11.6, width: 18.3, height: 18.3 })).toBe(true);
    expect(isPlausibleCarton({ weight: 16, length: 116, width: 18.3, height: 18.3 })).toBe(true);
  });

  // 562 of the 631 codes recorded in both systems agree inside 5%, and not one
  // sits between 1.05x and 5.76x. A centimetre of disagreement is two people
  // measuring, not a mistake.
  it("does not call a centimetre a contradiction", () => {
    expect(
      cartonsContradict(
        { weight: 10, length: 40, width: 30, height: 20 },
        { weight: 10, length: 41, width: 31, height: 19 }
      )
    ).toBe(false);
  });

  // The two systems order their axes differently, so the same box arrives
  // written two ways. 77/52/62 and 77/62/52 are one carton.
  it("compares size, not which side is which", () => {
    expect(
      cartonsContradict(
        { weight: 35, length: 77, width: 52, height: 62 },
        { weight: 35, length: 77, width: 62, height: 52 }
      )
    ).toBe(false);
  });

  // Half a record is not a disagreement. A carton with a missing side has
  // nothing to say about the other one, and saying otherwise would hand every
  // unmeasured line to whichever source answered second.
  it("has no opinion when either carton is incomplete", () => {
    expect(
      cartonsContradict(
        { weight: 16, length: 0, width: 0, height: 0 },
        { weight: 16, length: 116, width: 18.3, height: 18.3 }
      )
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Splitting a cart into consignments.
//
// The behaviour under test was measured against the live Easyship account on
// 2026-09-11: TNT, the only carrier on it that takes this catalogue's bulky
// half, quotes SINGLE-PARCEL consignments and nothing else. A second carton of
// any size drops it and leaves UPS Express - the dearest service in the pool -
// as the customer's only choice. See partitionConsignments for the figures.
// ---------------------------------------------------------------------------

describe("splitting a cart into consignments", () => {
  const box = (over: Partial<Parcel> = {}): Parcel => ({
    weight: 18,
    length: 45,
    width: 45,
    height: 37,
    ...over,
  });
  const longBox = (over: Partial<Parcel> = {}): Parcel => box({ length: 224, width: 8, height: 8, ...over });

  it("leaves a cart of ordinary parcels as ONE consignment", () => {
    const groups = partitionConsignments([box(), box(), box()]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(3);
  });

  // Each over-limit carton alone, because a second carton of any size costs us
  // every carrier that would have taken it.
  it("gives each over-limit carton a consignment of its own", () => {
    const groups = partitionConsignments([longBox(), longBox()]);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.length === 1)).toBe(true);
  });

  // The parcels stay together: CouriersPlease's Multi Box services take a stack
  // happily and cost far less per box than sending each one separately.
  it("keeps the parcel-sized cartons together alongside the bulky ones", () => {
    const groups = partitionConsignments([box(), longBox(), box()]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.length === 2)).toBeDefined();
    expect(groups.find((g) => g.length === 1 && g[0].length === 224)).toBeDefined();
  });
});

describe("a split cart, priced", () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  let hits: { url: string; parcels: number; longest: number }[] = [];

  beforeEach(() => {
    process.env = { ...saved };
    process.env.AUSPOST_API_KEY = "test-key";
    process.env.EASYSHIP_API_TOKEN = "test-token";
    process.env.FREIGHT_COLLECTION_CITY = "Thomastown";
    process.env.FREIGHT_COLLECTION_POSTCODE = "3074";
    process.env.FREIGHT_COLLECTION_STATE = "VIC";
    process.env.FREIGHT_MARGIN_PERCENT = "0";
    process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT = "0";
    hits = [];
  });
  afterEach(() => {
    process.env = { ...saved };
    globalThis.fetch = realFetch;
  });

  /**
   * Route the mock by WHAT IS IN THE CONSIGNMENT, not just by carrier, because
   * a split cart asks each carrier more than once and the whole point is that
   * the answers differ per group.
   */
  const carriers = (reply: (c: { easyship: boolean; parcels: number; longest: number }) => unknown) => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const easyship = u.includes("easyship");
      let parcels = 1;
      let longest = 0;
      if (easyship) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          parcels?: { box: { length: number; width: number; height: number } }[];
        };
        parcels = body.parcels?.length ?? 0;
        longest = Math.max(...(body.parcels ?? []).map((p) => Math.max(p.box.length, p.box.width, p.box.height)), 0);
      } else {
        longest = Number(new URL(u).searchParams.get("length") ?? 0);
      }
      hits.push({ url: u, parcels, longest });
      return new Response(JSON.stringify(reply({ easyship, parcels, longest })), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
  };

  const pac = (price: string) => ({
    services: { service: [{ code: "AUS_PARCEL_REGULAR", name: "Parcel Post", price }] },
  });
  const es = (charge: number, id: string, name: string, days = [1, 3]) => ({
    rates: [
      {
        total_charge: charge,
        courier_service: { id, name },
        min_delivery_time: days[0],
        max_delivery_time: days[1],
      },
    ],
  });

  const bulky = (c: { longest: number }) => c.longest > 105;

  // THE REGRESSION THIS WHOLE CHANGE EXISTS FOR. Whole-cart, the barbell drags
  // the parcels into a consignment only UPS Express will take. Split, the
  // barbell keeps TNT and the parcels keep their own cheap carrier, and the
  // customer is charged the sum rather than the penalty.
  it("prices a bulky item and a parcel as two consignments and adds them up", async () => {
    carriers((c) =>
      c.easyship
        ? bulky(c)
          ? es(200, "uuid-tnt", "TNT - Road Express")
          : es(50, "uuid-cp", "CouriersPlease - Multi Box STD")
        : pac("30.00")
    );
    const q = await quoteFreight([barbell(), item()], delivery);
    expect(q.ok).toBe(true);
    // The barbell can only go by TNT at 200; the parcel goes cheapest at 30.
    if (q.ok) expect(q.options[0].price).toBe(230);
  });

  // The quiet win. Australia Post used to be refused the WHOLE cart because one
  // line of it was over the parcel limits; now it is only refused the group that
  // actually is.
  it("still asks Australia Post for the parcel group of a bulky cart", async () => {
    carriers((c) => (c.easyship ? (bulky(c) ? es(200, "uuid-tnt", "TNT - Road Express") : es(50, "uuid-cp", "CouriersPlease")) : pac("30.00")));
    await quoteFreight([barbell(), item()], delivery);
    const pacCalls = hits.filter((h) => !h.url.includes("easyship"));
    expect(pacCalls).toHaveLength(1);
    // ...and never for the barbell, which PAC would only reject.
    expect(pacCalls[0].longest).toBe(45);
  });

  // Each over-limit carton is asked for on its own, which is the only shape TNT
  // will quote.
  it("asks for each bulky carton separately", async () => {
    carriers((c) => (c.easyship ? es(200, "uuid-tnt", "TNT - Road Express") : pac("30.00")));
    await quoteFreight([barbell({ quantity: 2 })], delivery);
    const esCalls = hits.filter((h) => h.url.includes("easyship"));
    expect(esCalls).toHaveLength(2);
    expect(esCalls.every((h) => h.parcels === 1)).toBe(true);
  });

  // The browser sends only the option id, and payment-intent re-quotes to decide
  // what to charge. A composite id that moved between those two calls would
  // refuse the order AFTER the card was captured.
  it("gives a split cart a stable, composite option id", async () => {
    carriers((c) =>
      c.easyship ? (bulky(c) ? es(200, "uuid-tnt", "TNT - Road Express") : es(50, "uuid-cp", "CouriersPlease")) : pac("30.00")
    );
    const first = await quoteFreight([barbell(), item()], delivery);
    clearFreightCache();
    const second = await quoteFreight([item(), barbell()], delivery);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.options[0].id).toMatch(/^split:/);
      // Same cart, lines added in the other order: the id must not move.
      expect(second.options[0].id).toBe(first.options[0].id);
    }
  });

  // The order is not delivered until its last consignment arrives.
  it("reports the SLOWEST leg as the transit time, not the sum", async () => {
    carriers((c) =>
      c.easyship
        ? bulky(c)
          ? es(200, "uuid-tnt", "TNT - Road Express", [2, 6])
          : es(50, "uuid-cp", "CouriersPlease", [1, 2])
        : pac("300.00")
    );
    const q = await quoteFreight([barbell(), item()], delivery);
    if (q.ok) {
      expect(q.options[0].daysTo).toBe(6);
      expect(q.options[0].daysFrom).toBe(2);
    }
  });

  // One unshippable consignment is an unshippable cart. Quoting part of an order
  // and silently shipping the rest for nothing is the outcome to avoid.
  it("fails the whole cart when one consignment has no carrier", async () => {
    carriers((c) => (c.easyship ? (bulky(c) ? { rates: [] } : es(50, "uuid-cp", "CouriersPlease")) : pac("30.00")));
    const q = await quoteFreight([barbell(), item()], delivery);
    expect(q.ok).toBe(false);
    if (!q.ok) expect(q.reason).toBe("oversize");
  });

  // A trolley of racks was always going to be priced by a person, and each group
  // costs a metered call.
  it("sends a cart of too many consignments to the quote flow without calling anyone", async () => {
    carriers(() => ({ rates: [] }));
    const q = await quoteFreight([barbell({ quantity: 7 })], delivery);
    expect(q).toMatchObject({ ok: false, reason: "too_many_parcels" });
    expect(hits).toHaveLength(0);
  });

  // The common case must not have changed at all: one call, and the carrier's
  // own option id rather than a composite.
  it("leaves an ordinary parcel cart exactly as it was", async () => {
    carriers((c) => (c.easyship ? es(50, "uuid-cp", "CouriersPlease - Multi Box STD") : pac("30.00")));
    const q = await quoteFreight([item({ quantity: 2 })], delivery);
    const esCalls = hits.filter((h) => h.url.includes("easyship"));
    expect(esCalls).toHaveLength(1);
    expect(esCalls[0].parcels).toBe(2);
    if (q.ok) {
      expect(q.options[0].id).not.toMatch(/^split:/);
      expect(q.options[0].price).toBe(50);
    }
  });
});

describe("stackIdentical", () => {
  const plate: Parcel = { weight: 2, length: 17, width: 17, height: 3.2 };

  it("puts four 1.5kg plates (SO-00000949) in one box", () => {
    expect(stackIdentical([plate, plate, plate, plate])).toEqual([
      { weight: 8, length: 17, width: 17, height: 12.8 },
    ]);
  });

  it("leaves a single carton and different cartons alone", () => {
    const other: Parcel = { weight: 5, length: 40, width: 30, height: 20 };
    expect(stackIdentical([plate, other])).toEqual([plate, other]);
  });

  it("stays inside AusPost's 22kg limit and fills boxes evenly", () => {
    const heavy: Parcel = { weight: 5, length: 20, width: 20, height: 5 };
    const out = stackIdentical(Array(5).fill(heavy));
    // 4 a box by weight, 5 units: 3 + 2.
    expect(out.map((p) => p.weight)).toEqual([15, 10]);
    expect(out.every((p) => p.weight <= 22)).toBe(true);
  });

  it("does not stack a carton too big to share a box", () => {
    const bar: Parcel = { weight: 12, length: 120, width: 10, height: 10 };
    expect(stackIdentical([bar, bar])).toHaveLength(2);
  });
});

describe("cheaperPacking", () => {
  const opt = (code: string, service: string, price: number): FreightOption => ({
    id: `auspost:${code}`, carrier: "Australia Post", service, serviceLevel: "standard", price,
  });

  it("takes the cheaper packing per service and says when it is packed together", () => {
    const loose = [opt("XS", "Extra small", 42.65), opt("REG", "Parcel Post", 84.6), opt("EXP", "Express Post", 103.5)];
    const together = [opt("REG", "Parcel Post", 31.35), opt("EXP", "Express Post", 58.1)];
    const out = cheaperPacking(loose, together) as FreightOption[];
    expect(out.map((o) => [o.id, o.service, o.price])).toEqual([
      ["auspost:XS", "Extra small", 42.65],
      ["auspost:REG", "Parcel Post (packed together)", 31.35],
      ["auspost:EXP", "Express Post (packed together)", 58.1],
    ]);
    expect(selectOptions(out)[0].id).toBe("auspost:REG");
  });

  it("falls back to whichever packing answered", () => {
    const loose = [opt("REG", "Parcel Post", 20)];
    expect(cheaperPacking(loose, { error: "x" })).toEqual(loose);
    expect((cheaperPacking({ error: "x" }, loose) as FreightOption[])[0].service).toBe("Parcel Post (packed together)");
  });
});
