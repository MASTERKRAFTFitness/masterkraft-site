// Live freight quoting at checkout, across TWO carriers, priced against each
// other on every request.
//
//   Australia Post, via the Postage Assessment Calculator (PAC)
//     https://developers.auspost.com.au/apis/pac/reference/domestic-parcel-postage
//   Easyship, a reseller fronting TNT, Aramex, CouriersPlease, Allied and others
//     https://developers.easyship.com/reference/rates_request
//
// WHY BOTH, AND NOT ONE. They win opposite ends of this catalogue, measured
// 2026-09-05 (docs/easyship-evaluation.md). Australia Post charges a FLAT
// national rate for small parcels - 1kg to Perth is the same $10.20 as 1kg to
// Melbourne - and Easyship cannot beat that, quoting $17.70 for the same carton.
// Above roughly 4kg AusPost turns steeply zoned and loses badly: a 21kg carton to
// Perth is $149.45 against Easyship's $111.20. And above the parcel limits
// Australia Post does not compete at all, because it refuses outright.
//
// So neither carrier is redundant, and the cheapest answer depends on the carton
// and the lane. Both are asked in PARALLEL, their options are pooled, and
// selectOptions() picks from the pool. The customer sees the winner, not the
// routing.
//
// THE PARCEL LIMITS ARE AUSTRALIA POST'S ONLY. PAC prices parcels, capped at
// 22kg, 105cm on the longest side and 0.25 cubic metres. Of the 186 products with
// usable carton data, 79 fit and 107 do not - racks, rigs, machines and benches
// are freight, not parcels. An over-limit carton is NOT sent to PAC and NOT
// guessed at; it simply means Australia Post is not a candidate. Easyship carries
// the whole catalogue envelope, verified to 601kg and 268cm, so those carts now
// get a real price instead of "calculated on quote".
//
// FAILS SOFT, ALWAYS. Every failure path - no credentials, a product without
// carton dimensions, an over-limit carton with no second carrier to take it, no
// common service, a network error - returns `ok: false` with a reason, and the
// checkout falls back to "calculated on quote". That is the honest answer and it
// matches the cart, the quote flow and the Shipping page. It must NEVER fall back
// to "Free": these are heavy goods and free freight would be a promise we cannot
// keep. One carrier failing is not a failure; both failing is.
//
// PRICED TWICE, DELIBERATELY. The checkout quotes to DISPLAY and
// payment-intent/route.ts quotes again to CHARGE, because the browser sends only
// the option id and never the price. Option ids are therefore namespaced by
// carrier and must stay stable for identical inputs, or the re-quote fails to
// match and the order is refused after the card is captured.
//
// A FREIGHT MATRIX SITS BESIDE THE CARRIERS. Zone x weight-band rates held in
// Supabase (lib/freight-matrix.ts), and a mode there - api, matrix,
// matrix_then_api, api_then_matrix, pooled - that decides which source prices
// a delivery. The default is `api`, which is everything above,
// unchanged. The matrix plugs in per consignment, so splitting, caching and the
// payment-intent re-quote treat its options like any carrier's.

import { reportCarrierFailure } from "@/lib/freight-alert";
import {
  cacheErrorTtlSeconds,
  cacheTtlSeconds,
  getCached,
  getOrQuote,
  setCached,
} from "@/lib/freight-cache";
import {
  loadMatrixConfig,
  matrixCarriesOversize,
  matrixHasRates,
  quoteMatrices,
  quoteOneMatrix,
  usesApi,
  usesMatrix,
  type FreightSource,
  type MatrixConfig,
} from "@/lib/freight-matrix";

const SERVICE_URL = "https://digitalapi.auspost.com.au/postage/parcel/domestic/service.json";
const EASYSHIP_RATES_URL = "https://public-api.easyship.com/2024-09/rates";
// A BACKSTOP AGAINST A HANG, not a speed target. Easyship answers in 2-4s and
// PAC in well under 1s; a call still open at 15s is not coming back, and the
// customer is watching "Calculating…" the whole time. A timeout is an ordinary
// carrier failure: the other carrier and the matrix still answer.
const CARRIER_TIMEOUT_MS = 15_000;
const GST = 1.1;

// Handling margin on top of the carrier's rate: packing labour, and the gap
// between a quote and the invoice that actually lands. 15% (Michael, 2026-08-20),
// overridable without a code change.
const DEFAULT_MARGIN_PERCENT = 15;
// Bulky consignments - anything holding a carton over the parcel limits - carry
// more: they take more handling, and the quote-to-invoice gap is wider on
// volume-priced freight. 20% (Michael, 2026-10-01), overridable the same way.
const DEFAULT_OVERSIZE_MARGIN_PERCENT = 20;

// AusPost domestic parcel limits. A consignment breaching any of these is not a
// parcel and PAC will not price it.
export const MAX_PARCEL_WEIGHT_KG = 22;
export const MAX_PARCEL_DIMENSION_CM = 105;
export const MAX_PARCEL_VOLUME_M3 = 0.25;

// PAC prices ONE parcel per call, so a cart costs one AusPost call per distinct
// carton shape. Identical cartons are priced once and multiplied. These caps stop
// a large order turning into a burst of API calls mid-checkout; past them the
// cart is priced as one pallet by the consolidating matrices, and goes to the
// quote flow only where none of them delivers.
//
// Easyship needs no such cap: it prices a whole consignment in ONE call, which is
// the latency win docs/freight-brief-bulky.md asked carriers for. MAX_DISTINCT
// therefore gates Australia Post only, while MAX_TOTAL stays a sanity limit on
// the consignment itself and applies to both.
const MAX_DISTINCT_PARCELS = 8;
const MAX_TOTAL_PARCELS = 30;

// HOW MANY SEPARATE CONSIGNMENTS one cart may be split into. See
// partitionConsignments: an over-limit carton is quoted on its own, because the
// carriers that take bulky goods will not quote a consignment holding anything
// else. Each group costs one metered Easyship call, so this is the ceiling on
// what a single checkout can spend of the allowance. Past it the cart goes on a
// pallet, as above.
const MAX_CONSIGNMENTS = 6;

export type FreightAddress = {
  city: string;
  state?: string;
  postcode: string;
  country: string;
  /**
   * Street line. Australia Post rates on postcodes alone and ignores this, but
   * Easyship's schema requires a line_1 on both ends. Optional here because the
   * checkout collects the suburb and postcode BEFORE the street, and we want a
   * freight figure on screen at that point rather than after the full address.
   */
  line1?: string;
};

export type Parcel = {
  weight: number; // kg
  length: number; // cm
  width: number; // cm
  height: number; // cm
};

// One line of the cart, already resolved server-side against WooCommerce so the
// weights and dimensions cannot be tampered with by the client.
export type FreightItem = {
  sku: string;
  name: string;
  quantity: number;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

export type FreightOption = {
  id: string;
  carrier: string;
  service: string;
  serviceLevel: string;
  /** GST-inclusive, margin applied - the number the customer is charged. */
  price: number;
  daysFrom?: number;
  daysTo?: number;
};

export type FreightQuote =
  | { ok: true; options: FreightOption[] }
  | {
      ok: false;
      reason:
        | "not_configured"
        | "incomplete_dimensions"
        | "oversize"
        | "too_many_parcels"
        | "too_expensive"
        | "no_services"
        | "error";
      detail?: string;
      /** SKUs missing carton data, so the gap can be reported and fixed. */
      missing?: string[];
      /** SKUs too big or heavy for a parcel, i.e. pallet freight. */
      oversize?: string[];
    };

type PacService = {
  code?: string;
  name?: string;
  price?: string | number;
  max_extra_cover?: number;
};

type PacResponse = {
  services?: { service?: PacService | PacService[] };
  error?: { errorMessage?: string; message?: string };
};

/**
 * The handling margin for a consignment. `oversize` is whether it holds any
 * carton over the parcel limits; partitionConsignments sends each such carton
 * alone, so in practice this is "is this the bulky item's own consignment".
 */
export function marginPercent(oversize = false): number {
  const v = parseFloat(
    (oversize ? process.env.FREIGHT_MARGIN_OVERSIZE_PERCENT : process.env.FREIGHT_MARGIN_PERCENT) ?? ""
  );
  if (Number.isFinite(v) && v >= 0) return v;
  return oversize ? DEFAULT_OVERSIZE_MARGIN_PERCENT : DEFAULT_MARGIN_PERCENT;
}

// AusPost publish RETAIL prices, which are GST-inclusive, so unlike the previous
// carrier we do NOT add GST. Every other price on this site is GST-inclusive, so
// this keeps freight consistent with the rest of the checkout.
//
// VERIFY AGAINST THE FIRST REAL QUOTE. If PAC turns out to return ex-GST figures
// for this account, set AUSPOST_PRICES_INCLUDE_GST=false rather than editing
// this file; getting it backwards undercharges freight by 10% on every order.
export function pricesIncludeGst(): boolean {
  return (process.env.AUSPOST_PRICES_INCLUDE_GST ?? "true").toLowerCase() !== "false";
}

// Easyship's own quote screen labels every row "Incl. GST" on this account
// (verified 2026-09-05), so the default matches Australia Post's: do NOT add GST
// on top. Same escape hatch, same reason - getting it backwards undercharges
// every freight-bearing order by 10%.
export function easyshipPricesIncludeGst(): boolean {
  return (process.env.EASYSHIP_PRICES_INCLUDE_GST ?? "true").toLowerCase() !== "false";
}

/**
 * The most we will quote online without a human looking at it, or 0 for no cap.
 *
 * WHY THIS EXISTS. Bulky freight is priced on VOLUME, not weight, and this
 * catalogue is full of things that are large, light and mostly air. Measured
 * 2026-09-06 against a live quote: the volumetric divisor is 250kg per m3, so a
 * 16kg medicine ball rack bills as 175kg and 38 of the 107 bulky products are
 * charged on volume at a mean 1.41x their real weight. One real consignment came
 * back at $446.58 against the $145 this business charged on the same lane three
 * months earlier.
 *
 * A ceiling lets the bulky items that price sensibly sell by card while the
 * volumetric disasters go to the quote flow, where a human was going to price
 * them anyway. It is the difference between opening 107 products all at once at
 * rates nobody has validated, and opening them as the evidence arrives.
 *
 * OFF BY DEFAULT. Unset means no cap and the behaviour is exactly as before -
 * this must never start silently refusing quotes because someone deployed a new
 * build. Set it deliberately.
 */
export function maxAutoQuote(): number {
  const v = parseFloat(process.env.FREIGHT_MAX_AUTO_QUOTE ?? "");
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Whether an option is priced entirely off a rate card in the freight matrix.
 *
 * THE CAP DOES NOT APPLY TO THESE. It exists because a live carrier's bulky
 * price is a guess until someone checks it - volumetric billing, a $446.58
 * consignment against the $145 charged three months earlier. A matrix rate is
 * the opposite: a contracted card someone loaded and switched on. Capping it
 * sent a 302kg cart of dumbbells and plates (Yeppoon, 2026-10-12) to "could not
 * be priced" when the answer was simply "it goes on a Mainfreight pallet", and
 * the customer left. Michael's call, 2026-10-13: Mainfreight bypasses the cap.
 *
 * A split cart is matrix-priced only when EVERY consignment is, so a carrier
 * guess cannot ride through on the back of one matrix leg.
 */
export function isMatrixPriced(option: Pick<FreightOption, "id">): boolean {
  const legs = option.id.replace(/^split:/, "").split("+");
  return legs.every((id) => id.replace(/^whole:/, "").startsWith("matrix:"));
}

/**
 * Which carriers the router is allowed to ask, from `FREIGHT_CARRIERS`.
 *
 * A comma-separated allowlist. Unset means BOTH, which is the measured-best
 * configuration and must stay the default: nothing should change carrier
 * behaviour because a variable was forgotten.
 *
 *   FREIGHT_CARRIERS=easyship           everything through Easyship
 *   FREIGHT_CARRIERS=auspost            parcels only, bulky to the quote flow
 *   FREIGHT_CARRIERS=auspost,easyship   both, priced against each other
 *
 * WHAT SETTING THIS TO `easyship` COSTS, so the trade is on the record rather
 * than rediscovered. Australia Post charges a FLAT national rate under about
 * 2kg that Easyship cannot match - 1kg to Perth measured at $10.20 direct
 * against $17.70 through Easyship on 2026-09-05 - and PAC calls are free while
 * Easyship's rates endpoint is metered against a monthly allowance. Routing
 * everything through one reseller therefore makes light parcels dearer and
 * roughly doubles metered call volume.
 *
 * It buys one dispatch workflow, one label source, one invoice and one tracking
 * feed, which is a real operational argument and Michael's call (2026-09-06).
 * The better version of it is connecting the Australia Post account INSIDE
 * Easyship, so their rates still appear but everything ships from one platform;
 * that needs a paid plan and a payment method on the account.
 */
export function enabledCarriers(): Set<string> {
  const raw = (process.env.FREIGHT_CARRIERS ?? "").trim();
  if (!raw) return new Set(["auspost", "easyship"]);
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function collectionAddress(): FreightAddress | null {
  const postcode = process.env.FREIGHT_COLLECTION_POSTCODE;
  const city = process.env.FREIGHT_COLLECTION_CITY;
  if (!postcode || !city) return null;
  return {
    city,
    state: process.env.FREIGHT_COLLECTION_STATE,
    postcode,
    country: process.env.FREIGHT_COLLECTION_COUNTRY ?? "Australia",
    line1: process.env.FREIGHT_COLLECTION_LINE1,
  };
}

/**
 * True once freight can be quoted at all: an origin, and at least ONE carrier
 * with credentials.
 *
 * Exported so freight-server.ts decides "is freight part of this order" with the
 * same rule the router uses to decide who to ask. They drifted once already -
 * gating on the Australia Post key alone would silently skip freight on an
 * Easyship-only deployment and charge goods with no delivery.
 */
export function freightConfigured(): boolean {
  if (collectionAddress() === null) return false;
  const on = enabledCarriers();
  return Boolean(
    (on.has("auspost") && process.env.AUSPOST_API_KEY) ||
      (on.has("easyship") && process.env.EASYSHIP_API_TOKEN)
  );
}

/**
 * freightConfigured, widened to the freight matrix: an origin, and either a
 * carrier with credentials or a matrix that some mode actually reads and that
 * holds a price. What freight-server.ts gates on, so a matrix-only deployment
 * with no carrier keys still charges freight rather than skipping it.
 */
export async function freightAvailable(): Promise<boolean> {
  if (freightConfigured()) return true;
  if (collectionAddress() === null) return false;
  const matrix = await loadMatrixConfig();
  return usesMatrix(matrix.source) && matrixHasRates(matrix);
}

// ONE PARCEL PER UNIT. Each product carries the dimensions of ITS OWN carton, so
// three barbells ship as three cartons rather than one impossible 63kg box. This
// is deliberately not "smart boxing": consolidating cartons ourselves would mean
// inventing packing rules we have no data for.
export function itemsToParcels(items: FreightItem[]): {
  parcels: Parcel[];
  missing: string[];
} {
  const parcels: Parcel[] = [];
  const missing: string[] = [];
  for (const item of items) {
    const usable =
      item.weightKg > 0 && item.lengthCm > 0 && item.widthCm > 0 && item.heightCm > 0;
    if (!usable) {
      missing.push(item.sku);
      continue;
    }
    for (let i = 0; i < Math.max(1, Math.floor(item.quantity)); i++) {
      parcels.push({
        weight: item.weightKg,
        // The API takes integer cm; round UP so we never under-declare a carton.
        length: Math.ceil(item.lengthCm),
        width: Math.ceil(item.widthCm),
        height: Math.ceil(item.heightCm),
      });
    }
  }
  return { parcels, missing };
}

// A carton has to be physically possible before it is worth asking whether a
// carrier will take it. These bounds are not carrier limits - they are the line
// between a measurement and a data-entry error.
export const MAX_PLAUSIBLE_SIDE_CM = 300;
export const MAX_PLAUSIBLE_VOLUME_M3 = 3;
export const MIN_PLAUSIBLE_SIDE_CM = 0.5;
// Density bounds, deliberately far apart: this is looking for a misplaced
// decimal point, not judging whether a box is well packed. Below 5 is lighter
// than expanded polystyrene and above 50,000 is denser than any metal. Anything
// between is somebody's real carton and is left alone - the pair of bounds that
// caught the errors without inventing new ones. See the note on the guard.
export const MIN_PLAUSIBLE_DENSITY_KG_M3 = 5;
export const MAX_PLAUSIBLE_DENSITY_KG_M3 = 50_000;

// WHEN TWO SOURCES HOLD THE SAME CARTON AND DISAGREE, how far apart do they have
// to be before one of them is wrong rather than merely rounded? Measured across
// the 631 codes carrying a complete carton in BOTH the frozen WooCommerce
// snapshot and Unleashed: 562 agree inside 5%, 69 disagree, and every one of the
// 69 is a factor-of-ten slip. NOTHING SITS BETWEEN 1.05x AND 5.76x. So the
// threshold has an empty margin either side of it and its exact value changes
// nothing today; 1.5 is chosen because half again is past any packing or
// rounding difference two people measuring the same box could produce.
export const CONTRADICTION_RATIO = 1.5;

/**
 * True when a carton could exist.
 *
 * WHY THIS IS NOT PARANOIA. Measured 2026-09-06: 40 sellable products carry
 * cartons recorded in MILLIMETRES in a centimetre field, and every one becomes
 * an ordinary box when divided by ten. `ABPBSB04`, a 12-inch foam plyo box,
 * reads 850 x 1000 x 305 - which is 259 cubic metres, and at Easyship's 250kg/m3
 * divisor prices as a four-tonne consignment.
 *
 * A side under half a centimetre is the same fault the other way: `SLLE2502`
 * records a height of 0.001cm, a decimal point in the wrong place.
 *
 * The point is not to hide bad data - `docs/freight-brief-bulky.md` and
 * `npm run report:coverage` both name it. It is that a quote must never be built
 * from a number nobody believes.
 *
 * SIZE ALONE IS NOT ENOUGH, AND THE SITE UNDER-CHARGED FOR A MONTH PROVING IT.
 * `MWBBFRU02` is a 14kg fixed barbell recorded in the frozen snapshot as
 * 10.54 x 1.63 x 1.63cm - every side inside the bounds above, 0.000028 cubic
 * metres, so it passed - which is 500,000 kg/m3, denser than any metal on earth.
 * There were 42 like it, up to a 41kg barbell in a box the size of a paperback.
 * They under-declare the consignment, the carrier weighs it, and we absorb the
 * difference. That is the exact loss this file says elsewhere it exists to stop.
 *
 * Rejecting them here rather than correcting the data is what freight-server's
 * candidate chain is FOR: the snapshot is asked first, an impossible carton is
 * skipped, and Unleashed's corrected 105.4 x 16.3 x 16.3 answers instead. All 42
 * resolve that way, so nothing is pushed onto the quote flow by this.
 *
 * THE BOUNDS ARE WIDE ON PURPOSE, and the first draft of them was wrong. Chosen
 * on density alone, "outside 100-8000 kg/m3" also condemned a 2kg ankle strap at
 * 25 x 8.5 x 1cm - a perfectly good carton that is merely dense - and would have
 * turned it into a two-and-a-half-metre one. An inflated 55cm fitness ball sits
 * near the floor legitimately. 5 and 50,000 catch the order-of-magnitude slips
 * and touch nothing real. See §0g of HANDOFF.md.
 *
 * NO WEIGHT MEANS NO OPINION. Density needs a mass, and a carton with dimensions
 * and no weight is common in the snapshot. Judging those would reject a box for
 * a field nobody filled in, so the density test is skipped and the size bounds
 * stand alone - the same "half a rule is worse than none" argument
 * defaultCartonFor makes about the satchel.
 */
export function isPlausibleCarton(p: Parcel): boolean {
  const sides = [p.length, p.width, p.height];
  if (sides.some((s) => !(s >= MIN_PLAUSIBLE_SIDE_CM) || s > MAX_PLAUSIBLE_SIDE_CM)) return false;
  const volumeM3 = (p.length * p.width * p.height) / 1e6;
  if (volumeM3 > MAX_PLAUSIBLE_VOLUME_M3) return false;
  if (p.weight > 0) {
    const density = p.weight / volumeM3;
    if (density < MIN_PLAUSIBLE_DENSITY_KG_M3 || density > MAX_PLAUSIBLE_DENSITY_KG_M3) return false;
  }
  return true;
}

/**
 * True when two records of the same carton cannot both be right.
 *
 * THE FAULT isPlausibleCarton CANNOT SEE. Density catches a slip of ten in every
 * axis at once, because a barbell in a matchbox is denser than any metal. It
 * cannot catch a slip in ONE axis: `MWBBFUR03` is a 16kg fixed barbell recorded
 * in the snapshot as 11.6 x 18.3 x 18.3cm, which is 4,100 kg/m3 - denser than
 * steel is not, and perfectly believable. The bar is 116cm long. Every side is in
 * bounds, the density is ordinary, and the carton is a tenth of the real one.
 *
 * Nothing about the carton ITSELF gives it away, so the only thing that can is
 * the second source holding the same box. Sides are sorted before they are
 * compared because the two systems order their axes differently - see the axis
 * mapping in lib/freight-server - and this asks about SIZE, not which side is
 * which.
 */
export function cartonsContradict(a: Parcel, b: Parcel): boolean {
  const sa = [a.length, a.width, a.height].sort((x, y) => y - x);
  const sb = [b.length, b.width, b.height].sort((x, y) => y - x);
  if ([...sa, ...sb].some((s) => !(s > 0))) return false;
  return sa.some((s, i) => Math.max(s / sb[i], sb[i] / s) >= CONTRADICTION_RATIO);
}

// A DEFAULT CARTON, FOR THE ONE CASE WHERE GUESSING IS HONEST.
//
// This codebase refuses to guess a carton everywhere else, and it is right to:
// an invented box under-declares a consignment, the carrier finds out, and we
// absorb the difference. That argument does not hold for a t-shirt.
//
// Apparel is 95 products with ZERO weights and ZERO dimensions recorded, and
// measuring 95 hoodies to discover they go in a satchel is not work worth doing.
// Every one of them fits the same satchel, and the numbers below are chosen to
// be GENEROUS rather than accurate: over-declaring raises the price the customer
// is quoted, which is recoverable, while under-declaring produces a carrier
// invoice larger than what we charged, which is not.
//
// 40 x 30 x 10cm at 1kg is 0.012m3 - comfortably a parcel by every Australia Post
// limit, so apparel prices as a satchel rather than as freight.
//
// KEEP THIS LIST SHORT. It is defensible for apparel because the whole group is
// one shape. It would not be defensible for Strength, where "no dimensions"
// spans a 2kg collar and a 300kg rack.
export const SATCHEL_GROUPS = new Set(["Apparel"]);
export const DEFAULT_SATCHEL: Parcel = { weight: 1, length: 40, width: 30, height: 10 };

/** The stand-in carton for a group that has one, or null for everything else. */
export function defaultCartonFor(group?: string): Parcel | null {
  return group && SATCHEL_GROUPS.has(group) ? { ...DEFAULT_SATCHEL } : null;
}

/** True when a carton is outside what Australia Post will carry as a parcel. */
export function isOversize(p: Parcel): boolean {
  const volumeM3 = (p.length * p.width * p.height) / 1e6;
  return (
    p.weight > MAX_PARCEL_WEIGHT_KG ||
    Math.max(p.length, p.width, p.height) > MAX_PARCEL_DIMENSION_CM ||
    volumeM3 > MAX_PARCEL_VOLUME_M3
  );
}

/**
 * Identical cartons stacked into shared boxes, for Australia Post only.
 *
 * WHY: every unit is its own carton, so four 1.5kg plates were priced as four
 * AusPost parcels at $10.20 each when one 8kg box of all four was $30.00
 * (SO-00000949, Michael 2026-12-02). Units of the same product are stacked on
 * their thinnest side, as many to a box as AusPost's weight, length and volume
 * limits allow, and the boxes are filled evenly. A carton that cannot share a
 * box (or has no twin in the cart) is left as it is.
 *
 * quoteAusPost prices both this and the loose cartons and offers whichever is
 * cheaper per service, so stacking can only ever lower a quote.
 */
export function stackIdentical(parcels: Parcel[]): Parcel[] {
  const groups = new Map<string, { parcel: Parcel; count: number }>();
  for (const p of parcels) {
    const key = `${p.weight}|${p.length}|${p.width}|${p.height}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { parcel: p, count: 1 });
  }
  const out: Parcel[] = [];
  for (const { parcel, count } of groups.values()) {
    const [thin, mid, long] = [parcel.length, parcel.width, parcel.height].sort((a, b) => a - b);
    const footprintM3 = (mid * long) / 1e6;
    const perBox = Math.min(
      parcel.weight > 0 ? Math.floor(MAX_PARCEL_WEIGHT_KG / parcel.weight) : count,
      thin > 0 ? Math.floor(MAX_PARCEL_DIMENSION_CM / thin) : 1,
      thin > 0 && footprintM3 > 0 ? Math.floor(MAX_PARCEL_VOLUME_M3 / (footprintM3 * thin)) : 1,
      count
    );
    if (count < 2 || perBox < 2 || isOversize(parcel)) {
      for (let i = 0; i < count; i++) out.push({ ...parcel });
      continue;
    }
    const boxes = Math.ceil(count / perBox);
    for (let b = 0; b < boxes; b++) {
      // Even fill: 5 units at 4 a box is 3 + 2, not 4 + 1.
      const n = Math.floor(count / boxes) + (b < count % boxes ? 1 : 0);
      out.push({
        weight: Math.round(parcel.weight * n * 1000) / 1000,
        length: long,
        width: mid,
        height: Math.round(thin * n * 10) / 10,
      });
    }
  }
  return out;
}

/** SKUs in this cart that are pallet freight rather than parcels. */
export function oversizeSkus(items: FreightItem[]): string[] {
  return items
    .filter((i) =>
      isOversize({
        weight: i.weightKg,
        length: Math.ceil(i.lengthCm),
        width: Math.ceil(i.widthCm),
        height: Math.ceil(i.heightCm),
      })
    )
    .map((i) => i.sku);
}

// The customer picks their own freight from a short list (Michael, 2026-12-02:
// "provide multiple freight options at checkout for the customer to choose").
// It was the cheapest plus one faster service (2026-08-20), and the checkout
// only ever charged the cheapest. Now, walking the pool cheapest first, an
// option is offered when it is quicker than everything cheaper already on the
// list, so each step up in price buys a quicker delivery. A dearer option that
// is known to be no quicker is never offered: it would only be a worse deal
// (on the preview, UPS at $95 over 4 days sat under CouriersPlease at $38 over
// 1-3). A carrier whose speed is unknown (AusPost's box sizes carry no transit
// time) is offered once, at its cheapest, rather than guessed away. Capped at
// MAX_FREIGHT_OPTIONS, always cheapest first, and the cheapest stays the
// default when the customer chooses nothing.
export const MAX_FREIGHT_OPTIONS = 4;
export function selectOptions(options: FreightOption[]): FreightOption[] {
  if (options.length <= 1) return options;
  const daysOf = (o: FreightOption) => o.daysTo ?? o.daysFrom;
  const UNKNOWN = Number.MAX_SAFE_INTEGER;
  const byPrice = [...options].sort((a, b) => a.price - b.price || (daysOf(a) ?? UNKNOWN) - (daysOf(b) ?? UNKNOWN));
  const picked: FreightOption[] = [];
  const carriers = new Set<string>();
  let quickest = UNKNOWN;
  for (const o of byPrice) {
    if (picked.length >= MAX_FREIGHT_OPTIONS) break;
    const days = daysOf(o);
    const quicker = days !== undefined && days < quickest;
    const unknownNewCarrier = days === undefined && !carriers.has(o.carrier);
    if (picked.length === 0 || quicker || unknownNewCarrier) {
      picked.push(o);
      carriers.add(o.carrier);
      if (days !== undefined) quickest = Math.min(quickest, days);
    }
  }
  return picked;
}

// PAC's service list does not carry transit times, so indicative days come from
// AusPost's published delivery standards, keyed by service code. They are used
// ONLY to decide which service counts as "faster" in selectOptions - never to
// promise a date. Anything unrecognised sorts last, which is the safe direction.
const TRANSIT_DAYS: Record<string, { from: number; to: number }> = {
  AUS_PARCEL_REGULAR: { from: 2, to: 6 },
  AUS_PARCEL_REGULAR_SATCHEL_500G: { from: 2, to: 6 },
  AUS_PARCEL_COURIER: { from: 1, to: 1 },
  AUS_PARCEL_EXPRESS: { from: 1, to: 3 },
  AUS_PARCEL_EXPRESS_SATCHEL_500G: { from: 1, to: 3 },
};

function serviceLevelFor(code: string): string {
  // "Road Express" is a road service, not an express one - TNT's cheapest and
  // slowest. Checked BEFORE the express rule, which would otherwise label the
  // standard bulky service as premium and mislead the customer.
  if (/ROAD/i.test(code)) return "standard";
  if (/COURIER/i.test(code)) return "courier";
  if (/EXPRESS|OVERNIGHT/i.test(code)) return "express";
  return "standard";
}

/**
 * Apply the handling margin, and GST only if the carrier rate excludes it.
 *
 * `includesGst` is per CARRIER, not global: the two are configured separately
 * because they are separate accounts and either could change independently.
 */
function priceFor(base: number, includesGst: boolean, oversize: boolean): number {
  if (!Number.isFinite(base) || base <= 0) return 0;
  const withMargin = base * (1 + marginPercent(oversize) / 100);
  const withGst = includesGst ? withMargin : withMargin * GST;
  return Math.round(withGst * 100) / 100;
}

const asArray = (s?: PacService | PacService[]): PacService[] =>
  Array.isArray(s) ? s : s ? [s] : [];

/** Price ONE carton. PAC takes a single parcel per call. */
async function quoteParcel(
  parcel: Parcel,
  fromPostcode: string,
  toPostcode: string,
  apiKey: string
): Promise<Map<string, { name: string; price: number }> | { error: string }> {
  const params = new URLSearchParams({
    from_postcode: fromPostcode,
    to_postcode: toPostcode,
    length: String(parcel.length),
    width: String(parcel.width),
    height: String(parcel.height),
    weight: String(parcel.weight),
  });
  let data: PacResponse;
  try {
    const res = await fetch(`${SERVICE_URL}?${params}`, {
      method: "GET",
      headers: { Accept: "application/json", "AUTH-KEY": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(CARRIER_TIMEOUT_MS),
    });
    // PAC returns its own error body with a 4xx, so read it before giving up.
    const body = (await res.json().catch(() => null)) as PacResponse | null;
    if (!res.ok) {
      return { error: body?.error?.errorMessage ?? body?.error?.message ?? `HTTP ${res.status}` };
    }
    data = body ?? {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "fetch failed" };
  }

  if (data.error) {
    return { error: data.error.errorMessage ?? data.error.message ?? "quote rejected" };
  }

  const out = new Map<string, { name: string; price: number }>();
  for (const s of asArray(data.services?.service)) {
    const code = String(s.code ?? "").trim();
    const price = Number(s.price ?? 0);
    if (!code || !Number.isFinite(price) || price <= 0) continue;
    out.set(code, { name: String(s.name ?? code), price });
  }
  return out;
}

/**
 * Every Australia Post option for a whole consignment, or a typed failure.
 *
 * PAC prices one parcel per call, so this fans out over distinct carton shapes
 * and sums. Only services EVERY carton can travel on survive, because the whole
 * consignment has to ship somehow and a service one carton cannot use is not a
 * service we can sell.
 */
async function quoteAusPostPacking(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress,
  apiKey: string
): Promise<FreightOption[] | { error: string }> {
  // Identical cartons are priced once and multiplied, so six of the same drop
  // pad is one API call rather than six.
  const groups = new Map<string, { parcel: Parcel; count: number }>();
  for (const p of parcels) {
    const key = `${p.weight}|${p.length}|${p.width}|${p.height}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { parcel: p, count: 1 });
  }
  if (groups.size > MAX_DISTINCT_PARCELS) {
    return { error: `${groups.size} carton types` };
  }

  const results = await Promise.all(
    [...groups.values()].map((g) =>
      quoteParcel(g.parcel, collection.postcode, delivery.postcode, apiKey).then((r) => ({
        r,
        count: g.count,
      }))
    )
  );

  // One bad carton fails this carrier. A partial total would undercharge the
  // order, so it is better to let the other carrier answer alone.
  for (const { r } of results) {
    if ("error" in r) return { error: r.error };
  }

  const totals = new Map<string, { name: string; price: number }>();
  let first = true;
  for (const { r, count } of results) {
    const services = r as Map<string, { name: string; price: number }>;
    if (first) {
      for (const [code, s] of services) totals.set(code, { name: s.name, price: s.price * count });
      first = false;
      continue;
    }
    for (const code of [...totals.keys()]) {
      const s = services.get(code);
      if (!s) totals.delete(code);
      else totals.get(code)!.price += s.price * count;
    }
  }

  const includesGst = pricesIncludeGst();
  const oversize = parcels.some((p) => isOversize(p));
  return [...totals.entries()]
    .map(([code, s]) => ({
      id: `auspost:${code}`,
      carrier: "Australia Post",
      service: s.name,
      serviceLevel: serviceLevelFor(code),
      price: priceFor(s.price, includesGst, oversize),
      daysFrom: TRANSIT_DAYS[code]?.from,
      daysTo: TRANSIT_DAYS[code]?.to,
    }))
    .filter((o) => o.price > 0);
}

/**
 * Australia Post for the cart, packed loose (one carton per unit) and with
 * identical units stacked into shared boxes (see stackIdentical). Each service
 * is offered at whichever packing is cheaper; a service won by the stacked
 * packing says "packed together", which is also what tells the warehouse to
 * put those units in one box. The id stays `auspost:<code>`, so the payment
 * re-quote lands on the same option and the same price.
 */
async function quoteAusPost(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress,
  apiKey: string
): Promise<FreightOption[] | { error: string }> {
  const stacked = stackIdentical(parcels);
  if (stacked.length >= parcels.length) return quoteAusPostPacking(parcels, collection, delivery, apiKey);
  const [loose, together] = await Promise.all([
    quoteAusPostPacking(parcels, collection, delivery, apiKey),
    quoteAusPostPacking(stacked, collection, delivery, apiKey),
  ]);
  return cheaperPacking(loose, together);
}

/** Per service, the cheaper of the loose and stacked AusPost quotes. */
export function cheaperPacking(
  loose: FreightOption[] | { error: string },
  together: FreightOption[] | { error: string }
): FreightOption[] | { error: string } {
  if ("error" in together) return loose;
  const tag = (o: FreightOption): FreightOption => ({ ...o, service: `${o.service} (packed together)` });
  if ("error" in loose) return together.map(tag);
  const byId = new Map<string, FreightOption>();
  for (const o of loose) byId.set(o.id, o);
  for (const o of together) {
    const l = byId.get(o.id);
    if (!l || o.price < l.price) byId.set(o.id, tag(o));
  }
  return [...byId.values()];
}

type EasyshipRate = {
  total_charge?: number | string;
  courier_service?: { id?: string; name?: string };
  min_delivery_time?: number;
  max_delivery_time?: number;
};

/**
 * Easyship names a service as "TNT - Road Express", one string carrying both the
 * carrier and the service. Split it so the customer sees "TNT" as the carrier
 * rather than "Easyship", which is a billing relationship they have no reason to
 * care about. Anything without the separator is shown whole.
 */
function splitEasyshipService(name: string): { carrier: string; service: string } {
  const at = name.indexOf(" - ");
  if (at <= 0) return { carrier: name.trim() || "Easyship", service: name.trim() };
  return { carrier: name.slice(0, at).trim(), service: name.slice(at + 3).trim() };
}

/**
 * Every Easyship option for a whole consignment, or a typed failure.
 *
 * ONE CALL FOR THE WHOLE CART. `parcels` is an array, so unlike PAC there is no
 * fan-out and no per-carton summing: the returned `total_charge` already covers
 * the consignment. This is the single biggest reason to have them.
 */
async function quoteEasyship(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress,
  token: string
): Promise<FreightOption[] | { error: string }> {
  // Easyship requires a street line at both ends. Rating is driven by the
  // suburb, postcode and the carton, so a placeholder keeps a quote on screen
  // while the customer is still typing their address. It is never used to
  // dispatch anything - booking a real consignment will carry the real address.
  // TRUNCATED AT 35, because Easyship rejects the WHOLE request if either street
  // line is longer - "origin_address.line_1 is too long (maximum is 35
  // characters)" - and it took down every Easyship quote in production on
  // 2026-09-06 when FREIGHT_COLLECTION_LINE1 was set to a full address rather
  // than a street. A carrier must not be lost to a config typo, and a slightly
  // clipped street on a rating call costs nothing: it is the suburb and postcode
  // that price the consignment.
  const line = (a: FreightAddress) => (a.line1?.trim() || "1 Main St").slice(0, 35);
  const body = {
    origin_address: {
      line_1: line(collection),
      city: collection.city,
      state: collection.state ?? "",
      postal_code: collection.postcode,
      country_alpha2: "AU",
    },
    destination_address: {
      line_1: line(delivery),
      city: delivery.city,
      state: delivery.state ?? "",
      postal_code: delivery.postcode,
      country_alpha2: "AU",
    },
    // Domestic only, so there is nothing to collect at a border. Stated rather
    // than omitted so the rate never comes back carrying an import duty line.
    incoterms: "DDU",
    parcels: parcels.map((p) => ({
      total_actual_weight: p.weight,
      box: { length: p.length, width: p.width, height: p.height },
      items: [
        {
          description: "Gym equipment",
          // REQUIRED, despite the schema calling it nullable: Easyship rejects
          // the whole request with 422 unless an item carries a `category` slug
          // or an `hs_code`. Slugs come from GET /2024-09/item_categories, and
          // `sport_leisure` maps to HS 9506910000 - "equipment for general
          // physical exercise, gymnastics or athletics" - which is the catalogue.
          category: "sport_leisure",
          quantity: 1,
          actual_weight: p.weight,
          dimensions: { length: p.length, width: p.width, height: p.height },
          declared_currency: "AUD",
          // The schema demands a positive value. This is a DOMESTIC rating call,
          // so nothing is declared to customs and the figure does not reach a
          // carrier. It would have to become the real line value before turning
          // Easyship's insurance on, which prices off declared value.
          declared_customs_value: 100,
          origin_country_alpha2: "AU",
        },
      ],
    })),
  };

  let json: { rates?: EasyshipRate[] } | null;
  try {
    const res = await fetch(EASYSHIP_RATES_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(CARRIER_TIMEOUT_MS),
    });
    const parsed = (await res.json().catch(() => null)) as
      | {
          rates?: EasyshipRate[];
          error?: { message?: string; details?: string[] };
          message?: string;
        }
      | null;
    if (!res.ok) {
      // `details` is where Easyship names the offending FIELD; `message` is the
      // useless "The request body content is not valid." on its own. Keep both,
      // because a rate call that fails while the other carrier succeeds is
      // otherwise invisible - which is exactly how the missing `category` above
      // went unnoticed until a cart had no second carrier to fall back on.
      const details = Array.isArray(parsed?.error?.details)
        ? parsed.error.details.join("; ")
        : "";
      const message = parsed?.error?.message ?? parsed?.message ?? `HTTP ${res.status}`;
      return { error: details ? `${message} ${details}` : message };
    }
    json = parsed;
  } catch (e) {
    return { error: e instanceof Error ? e.message : "fetch failed" };
  }

  const includesGst = easyshipPricesIncludeGst();
  const oversize = parcels.some((p) => isOversize(p));
  return (json?.rates ?? [])
    .map((r) => {
      const id = String(r.courier_service?.id ?? "").trim();
      const name = String(r.courier_service?.name ?? "").trim();
      const { carrier, service } = splitEasyshipService(name);
      return {
        id: `easyship:${id}`,
        carrier,
        service,
        // Unlike PAC, Easyship returns real transit times, so serviceLevel is
        // read off the name only to label the option, never to invent a date.
        serviceLevel: serviceLevelFor(name),
        price: priceFor(Number(r.total_charge), includesGst, oversize),
        daysFrom: r.min_delivery_time,
        daysTo: r.max_delivery_time,
      };
    })
    .filter((o) => o.id !== "easyship:" && o.price > 0);
}

/**
 * The cache key: everything that can change the ANSWER, and nothing else.
 *
 * Cartons are sorted, so two carts holding the same boxes in a different order
 * share one entry. The handling margin and both GST flags are included because
 * they change the number we return, and a cached price that outlived a margin
 * change would be charged.
 *
 * `line1` is deliberately EXCLUDED. Carriers rate on the suburb and postcode,
 * not the street, and the checkout quotes while the customer is still typing
 * their address - keying on it would miss on every keystroke and cost exactly
 * the calls this exists to save. If a carrier is ever added that prices off the
 * street, this is the line that has to change.
 *
 * `route` is the freight source and matrix version for keys whose answer can
 * come from the matrix, so a rate edit or a mode switch is never served stale.
 * The carriers' own per-consignment entries omit it: their answer does not
 * depend on the matrix, and keeping them shared saves metered calls.
 */
function cacheKey(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress,
  route = ""
): string {
  const boxes = boxSignature(parcels);
  const to = [delivery.postcode, delivery.city, delivery.state ?? "", delivery.country]
    .map((v) => v.trim().toLowerCase())
    .join("|");
  const config = `${marginPercent()}|${marginPercent(true)}|${pricesIncludeGst()}|${easyshipPricesIncludeGst()}|${maxAutoQuote()}|${[...enabledCarriers()].sort().join("+")}`;
  return `${collection.postcode}>${to}>${boxes}>${config}${route ? `>${route}` : ""}`;
}

/**
 * How long an answer is worth remembering.
 *
 * The three reasons decided locally, before any carrier is asked, cost nothing
 * to recompute and must NOT be cached: they depend on configuration and cart
 * contents that change between requests, and a stale `not_configured` would keep
 * freight switched off after the credentials arrived.
 */
function cacheableFor(quote: FreightQuote): number {
  if (quote.ok) return cacheTtlSeconds();
  if (
    quote.reason === "not_configured" ||
    quote.reason === "incomplete_dimensions" ||
    quote.reason === "too_many_parcels"
  ) {
    return 0;
  }
  return cacheErrorTtlSeconds();
}

/**
 * The cartons of a consignment, in a canonical order.
 *
 * Shared by the cache key and the splitter so "the same boxes" means one thing.
 * A `function` rather than a `const` because cacheKey above is declared first
 * and relies on hoisting.
 */
function boxSignature(parcels: Parcel[]): string {
  return parcels
    .map((p) => `${p.weight}x${p.length}x${p.width}x${p.height}`)
    .sort()
    .join(",");
}

/**
 * Split a cart into the consignments it will actually be quoted as.
 *
 * WHY A CART IS NOT ONE CONSIGNMENT. Measured against the live Easyship account
 * on 2026-09-11, Thomastown to Melbourne:
 *
 *   1 x 224cm barbell               6 rates, cheapest TNT Road Express $168.37
 *   2 x 224cm barbell               1 rate,  UPS Express Saver        $394.20
 *   1 x barbell + 1 x 1kg satchel   1 rate,  UPS Express Saver        $232.74
 *   2 x 21kg carton                 3 rates, CouriersPlease Multi Box  $48.21
 *
 * TNT - the ONLY carrier on this account that takes the bulky half of the
 * catalogue - quotes SINGLE-PARCEL consignments and nothing else. A second
 * carton of any size removes it, and that is not about mixing bulky with small:
 * two barbells and no parcels at all lose it just as completely. What is left is
 * UPS Express, the dearest service in the pool, and it was being shown to the
 * customer as their only choice - $450.00 for a cart whose parts quote at
 * $249.07 when asked separately.
 *
 * So each over-limit carton is quoted ALONE, and everything parcel-sized is
 * quoted together, because CouriersPlease's Multi Box services take a stack of
 * cartons happily and cost far less per box than sending each one on its own.
 * Splitting all the way down would cost MORE, not less: the same cart as five
 * single-carton consignments comes to $278.09 against $249.07.
 *
 * A cart with nothing over the parcel limits returns ONE group and is quoted
 * exactly as it was before this existed. That is the common case and it must
 * stay a single metered call.
 */
export function partitionConsignments<P extends Parcel>(parcels: P[]): P[][] {
  const bulky = parcels.filter((p) => isOversize(p));
  if (bulky.length === 0) return [parcels];
  const rest = parcels.filter((p) => !isOversize(p));
  return [...bulky.map((p) => [p]), ...(rest.length > 0 ? [rest] : [])];
}

type ConsignmentResult =
  | { ok: true; options: FreightOption[] }
  | { ok: false; reason: "oversize" | "error" | "no_services"; detail?: string };

/** Where one delivery's price comes from: decided once per quote, by zone. */
type Route = { source: FreightSource; matrix: MatrixConfig };

/**
 * Price ONE consignment from whichever source the route names.
 *
 * The matrix is a local lookup and costs nothing, so it is asked first whenever
 * it could answer; the carriers are only called when the mode needs them. In
 * `api_then_matrix` the carriers' failure is still reported by quoteCarriers
 * before the matrix covers for it - falling back is not a reason to go quiet.
 */
async function quoteConsignment(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress,
  route: Route
): Promise<ConsignmentResult> {
  const oversize = parcels.some((p) => isOversize(p));
  const fromMatrix = (): ConsignmentResult | null => {
    const options = quoteMatrices(route.matrix, {
      parcels,
      oversize,
      postcode: delivery.postcode,
      marginPercent: marginPercent(oversize),
    });
    return options ? { ok: true, options } : null;
  };
  // The matrix could not price it and nothing else will be asked.
  const uncovered: ConsignmentResult = oversize
    ? { ok: false, reason: "oversize" }
    : { ok: false, reason: "no_services" };

  switch (route.source) {
    case "api":
      return quoteCarriers(parcels, collection, delivery);
    case "matrix":
      return fromMatrix() ?? uncovered;
    case "matrix_then_api":
      return fromMatrix() ?? quoteCarriers(parcels, collection, delivery);
    case "api_then_matrix": {
      const api = await quoteCarriers(parcels, collection, delivery);
      return api.ok ? api : (fromMatrix() ?? api);
    }
    case "pooled": {
      const api = await quoteCarriers(parcels, collection, delivery);
      const m = fromMatrix();
      if (!m || !m.ok) return api;
      return api.ok ? { ok: true, options: [...api.options, ...m.options] } : m;
    }
  }
}

/**
 * Price ONE consignment with every carrier that can carry it.
 *
 * This is what quoteFreight used to be, lifted out whole so that a split cart
 * asks the same question once per group and the answers can be added up.
 *
 * IT KEEPS ITS OWN CACHE ENTRY, keyed on its own cartons, and that is what makes
 * splitting affordable against a metered allowance: a barbell priced in one cart
 * is free in the next, and the parcel group of a five-line order is one entry
 * however many times the customer edits their address.
 *
 * Returns the RAW pooled options rather than a selection. The ceiling and
 * selectOptions are applied once to the COMBINED answer, because "the cheapest
 * option" is only meaningful across the whole order.
 */
async function quoteCarriers(
  parcels: Parcel[],
  collection: FreightAddress,
  delivery: FreightAddress
): Promise<ConsignmentResult> {
  const key = cacheKey(parcels, collection, delivery);
  const cached = getCached<ConsignmentResult>(key);
  if (cached) return cached;

  const auspostKey = process.env.AUSPOST_API_KEY;
  const easyshipToken = process.env.EASYSHIP_API_TOKEN;
  const on = enabledCarriers();

  // An over-limit carton does not fail the consignment any more - it just rules
  // Australia Post out. PAC would reject the request, so asking is a wasted call
  // and a slower checkout. Note this is now decided PER GROUP, which is the
  // quiet win in the split: the parcel-sized group of a cart carrying a rack is
  // no longer denied Australia Post because of the rack.
  const oversize = parcels.some((p) => isOversize(p));
  const askAusPost = on.has("auspost") && Boolean(auspostKey) && !oversize;
  const askEasyship = on.has("easyship") && Boolean(easyshipToken);

  const ms: Record<string, number> = {};
  const timed = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await run();
    } finally {
      ms[name] = Date.now() - started;
    }
  };
  const [ap, es] = await Promise.all([
    askAusPost
      ? timed("auspost", () => quoteAusPost(parcels, collection, delivery, auspostKey as string))
      : Promise.resolve(null),
    askEasyship
      ? timed("easyship", () => quoteEasyship(parcels, collection, delivery, easyshipToken as string))
      : Promise.resolve(null),
  ]);
  // Only on a cache miss, so a line here means a carrier was actually asked.
  // Same request id as the [freight/quote] line, which is how the two join.
  if (askAusPost || askEasyship) console.log("[freight/carriers]", JSON.stringify(ms));

  const options: FreightOption[] = [];
  const errors: string[] = [];
  for (const [carrier, r] of [
    ["Australia Post", ap],
    ["Easyship", es],
  ] as const) {
    if (r === null) continue;
    if ("error" in r) {
      errors.push(`${carrier}: ${r.error}`);
      // Say so out loud. A carrier dropping out of the pool is invisible from
      // the outside - the other one answers and the checkout carries on - which
      // is how an exhausted Easyship allowance went unnoticed for an afternoon.
      reportCarrierFailure(carrier, r.error);
    } else {
      options.push(...r);
    }
  }

  // Nothing could carry it. Say WHY in the most useful order: an over-limit
  // consignment with no carrier for it is "oversize", which the checkout turns
  // into the honest "ships as freight" message. A carrier that broke is an
  // error. Everything else genuinely had no service to offer.
  const result: ConsignmentResult =
    options.length > 0
      ? { ok: true, options }
      : oversize && !askEasyship
        ? { ok: false, reason: "oversize" }
        : errors.length > 0
          ? { ok: false, reason: "error", detail: errors.join("; ") }
          : oversize
            ? { ok: false, reason: "oversize" }
            : { ok: false, reason: "no_services" };

  setCached(key, result, result.ok ? cacheTtlSeconds() : cacheErrorTtlSeconds());
  return result;
}

/**
 * Fold one chosen option per consignment into the single line the customer sees.
 *
 * The customer buys ONE delivery, not a basket of them, so a split cart has to
 * come back looking like everything else in the checkout: a price, a carrier and
 * a transit time. What they are not shown is the routing, which is ours to worry
 * about - the same principle selectOptions already applies to two carriers.
 */
function composite(chosen: FreightOption[]): FreightOption {
  const price = Math.round(chosen.reduce((s, o) => s + o.price, 0) * 100) / 100;
  const carriers = [...new Set(chosen.map((o) => o.carrier))];
  const levels = [...new Set(chosen.map((o) => o.serviceLevel))];

  // THE ORDER IS NOT DELIVERED UNTIL ITS LAST CONSIGNMENT ARRIVES, so the
  // transit time is the SLOWEST leg - never the sum, and never the quickest.
  // Unknown anywhere means unknown overall, which sorts last in selectOptions
  // and is the safe direction: it can only lose a race it might have won.
  const slowest = (get: (o: FreightOption) => number | undefined): number | undefined => {
    const vs = chosen.map(get);
    return vs.every((v) => typeof v === "number") ? Math.max(...(vs as number[])) : undefined;
  };

  return {
    // Composite and deterministic, because payment-intent re-quotes and matches
    // on this id to decide what to charge. The groups are in canonical order
    // before this is built, so an identical cart yields an identical id.
    id: `split:${chosen.map((o) => o.id).join("+")}`,
    carrier:
      carriers.length === 1
        ? carriers[0]
        : carriers.length === 2
          ? carriers.join(" + ")
          : "Multiple carriers",
    service: `${chosen.length} consignments`,
    serviceLevel: levels.length === 1 ? levels[0] : "standard",
    price,
    daysFrom: slowest((o) => o.daysFrom),
    daysTo: slowest((o) => o.daysTo),
  };
}

/**
 * Build the whole-order options from each consignment's own options.
 *
 * ONE GROUP IS RETURNED UNTOUCHED, ids and all. A cart with nothing over the
 * parcel limits must behave exactly as it did before splitting existed, down to
 * the option ids that payment-intent matches on.
 *
 * With more than one group there is no honest way to offer the customer every
 * combination - two groups of six services is thirty-six lines - so the same two
 * questions selectOptions asks of one carrier are asked of each group: what is
 * the cheapest way to send this, and what is the fastest. Those give a cheapest
 * whole order and a fastest whole order, and selectOptions then does its usual
 * job of dropping the second when it is not actually faster.
 */
function combineConsignments(groups: FreightOption[][]): FreightOption[] {
  if (groups.length === 1) return groups[0];

  const speed = (o: FreightOption) => o.daysTo ?? o.daysFrom ?? Number.MAX_SAFE_INTEGER;
  const cheapestOf = (opts: FreightOption[]) =>
    [...opts].sort((a, b) => a.price - b.price || speed(a) - speed(b))[0];
  const fastestOf = (opts: FreightOption[]) =>
    [...opts].sort((a, b) => speed(a) - speed(b) || a.price - b.price)[0];

  const cheapest = composite(groups.map(cheapestOf));
  const fastest = composite(groups.map(fastestOf));
  return cheapest.id === fastest.id ? [cheapest] : [cheapest, fastest];
}

/**
 * The whole cart as ONE consignment, priced by every consolidating matrix.
 *
 * WHY. partitionConsignments sends each bulky carton alone because TNT will
 * take nothing else. A line-haul carrier charges a MINIMUM per consignment -
 * Mainfreight's is ~$100 on most lanes, and it decides the price of almost
 * everything under 100kg - so the same split would charge that minimum once per
 * carton: three barbells at $308 instead of $103. Asking the consolidating
 * matrices about the whole cart as well, and letting the cheaper answer win, is
 * what keeps the TNT workaround from costing us on every other carrier.
 *
 * Ids are prefixed `whole:` so they can never collide with a single-consignment
 * option carrying the same matrix rate.
 */
function wholeCartOptions(
  parcels: Parcel[],
  delivery: FreightAddress,
  matrix: MatrixConfig
): FreightOption[] {
  const oversize = parcels.some((p) => isOversize(p));
  const input = {
    parcels,
    oversize,
    postcode: delivery.postcode,
    marginPercent: marginPercent(oversize),
  };
  return matrix.matrices
    .filter((m) => m.consolidate)
    .flatMap((m) => quoteOneMatrix(m, input))
    .map((o) => ({ ...o, id: `whole:${o.id}` }));
}

/**
 * Price a cart with every carrier that can carry it, and return the best of the
 * pooled options.
 *
 * The cart is first split into consignments (see partitionConsignments), and
 * every consignment is priced CONCURRENTLY, each asking both carriers
 * concurrently in turn - so neither a second carrier nor a second consignment
 * costs extra latency. The request takes as long as the slowest single call.
 *
 * A carrier that fails is dropped and the other one still answers. A
 * CONSIGNMENT that cannot be carried, though, fails the whole cart: quoting part
 * of an order and silently shipping the rest for nothing is the one outcome
 * worse than sending the customer to the quote flow.
 */
export async function quoteFreight(
  items: FreightItem[],
  delivery: FreightAddress
): Promise<FreightQuote> {
  const collection = collectionAddress();
  if (!collection) return { ok: false, reason: "not_configured" };

  // WHICH SOURCE PRICES THIS DELIVERY: the mode in freight_matrix_settings.
  // With no database or no migration this is `api` and everything below behaves
  // exactly as it did before the matrix existed. See lib/freight-matrix.ts.
  const matrix = await loadMatrixConfig();
  const source = matrix.source;
  const route: Route = { source, matrix };
  const apiReady = usesApi(source) && freightConfigured();
  const matrixReady = usesMatrix(source) && matrixHasRates(matrix);
  if (!apiReady && !matrixReady) return { ok: false, reason: "not_configured" };

  const { parcels, missing } = itemsToParcels(items);
  // Fail the WHOLE cart, not just the line: quoting part of an order and
  // silently shipping the rest for nothing is worse than quoting none of it.
  if (missing.length > 0 || parcels.length === 0) {
    return { ok: false, reason: "incomplete_dimensions", missing };
  }

  // Checked AFTER the local validations, so a key is only ever built for a cart
  // that would actually reach a carrier. This is the WHOLE-CART entry; each
  // consignment caches itself separately inside quoteCarriers.
  const key = cacheKey(parcels, collection, delivery, `${source}|${matrix.version}`);
  // SHARED ACROSS INSTANCES, not just this one: the checkout prices the address
  // in the background before Calculate Freight is pressed, and on Vercel the
  // button's request usually lands on a different instance. See getOrQuote.
  return getOrQuote(key, cacheableFor, async (): Promise<FreightQuote> => {
    // Canonical order, so the composite option id below is stable for identical
    // carts however the lines happened to be added.
    const groups = partitionConsignments(parcels).sort((a, b) =>
      boxSignature(a).localeCompare(boxSignature(b))
    );
    // PAST THE CAPS, IT GOES ON A PALLET. The caps exist to stop a big cart
    // becoming a burst of carrier calls, not to refuse it: ten barbells are ten
    // consignments to TNT but one pallet to a line-haul card (Michael, 27 Oct
    // 2026). So the consolidating matrices price the whole cart, and only a cart
    // none of them covers still goes to the quote flow.
    const overCap =
      parcels.length > MAX_TOTAL_PARCELS
        ? `${parcels.length} cartons`
        : groups.length > MAX_CONSIGNMENTS
          ? `${groups.length} consignments`
          : null;
    if (overCap) {
      const pallet = usesMatrix(source) ? wholeCartOptions(parcels, delivery, matrix) : [];
      const quote: FreightQuote =
        pallet.length > 0 ? pickOptions(pallet) : { ok: false, reason: "too_many_parcels", detail: overCap };
      return quote;
    }

    // PRE-FLIGHT, AND IT MUST STAY BEFORE THE FIRST CALL. If nothing on the
    // account can carry an over-limit carton, this cart is going to the quote flow
    // whatever the other consignments come back with - so asking is a wasted call
    // and a slower checkout. Splitting made this worth stating explicitly: without
    // it the parcel-sized group of a cart carrying an unshippable rack would go to
    // a carrier on its own, and with Easyship enabled that is a METERED call spent
    // on an answer that cannot be used.
    const carriesOversize =
      (usesApi(source) && enabledCarriers().has("easyship") && Boolean(process.env.EASYSHIP_API_TOKEN)) ||
      (usesMatrix(source) && matrixCarriesOversize(matrix, delivery.postcode));
    if (!carriesOversize && groups.some((g) => g.some((p) => isOversize(p)))) {
      return { ok: false, reason: "oversize", oversize: oversizeSkus(items) };
    }

    const results = await Promise.all(
      groups.map((g) => quoteConsignment(g, collection, delivery, route))
    );

    const failures = results.filter((r): r is Extract<ConsignmentResult, { ok: false }> => !r.ok);

    // A split cart is ALSO offered to each consolidating matrix as one
    // consignment - see `consolidate` in the migration. It can rescue a cart whose
    // split could not be carried, and it competes on price with one that could.
    const whole =
      groups.length > 1 && usesMatrix(source) ? wholeCartOptions(parcels, delivery, matrix) : [];

    let quote: FreightQuote;
    if (failures.length > 0 && whole.length === 0) {
      // One unshippable consignment is an unshippable cart. Report the most
      // explanatory reason rather than the first: "oversize" tells the customer
      // this is freight and a person will price it, which is both true and
      // actionable, where "error" tells them nothing.
      const oversize = oversizeSkus(items);
      const errors = failures.filter((f) => f.reason === "error").map((f) => f.detail ?? "");
      quote = failures.some((f) => f.reason === "oversize")
        ? { ok: false, reason: "oversize", oversize }
        : errors.length > 0
          ? { ok: false, reason: "error", detail: errors.join("; ") }
          : { ok: false, reason: "no_services" };
    } else {
      quote = pickOptions([
        ...(failures.length === 0
          ? combineConsignments(results.map((r) => (r as { options: FreightOption[] }).options))
          : []),
        ...whole,
      ]);
    }
    return quote;
  });
}

/** The options a priced cart offers, after the auto-quote cap. */
function pickOptions(options: FreightOption[]): FreightQuote {
  // Applied BEFORE selectOptions, so an over-ceiling express service is never
  // offered as the "faster" second option either. The cheapest is what decides
  // whether this cart can be sold online at all.
  const cap = maxAutoQuote();
  // Matrix rates are exempt - see isMatrixPriced.
  const affordable =
    cap > 0 ? options.filter((o) => o.price <= cap || isMatrixPriced(o)) : options;
  const cheapest = options.length > 0 ? Math.min(...options.map((o) => o.price)) : 0;

  return affordable.length > 0
    ? { ok: true, options: selectOptions(affordable) }
    : options.length > 0
      ? {
          ok: false,
          reason: "too_expensive",
          detail: `cheapest $${cheapest.toFixed(2)} over the $${cap.toFixed(2)} cap`,
        }
      : { ok: false, reason: "no_services" };
}
