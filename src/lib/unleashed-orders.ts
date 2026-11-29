// Writing a web order straight into the ERP, instead of into WooCommerce and
// hoping Wbsync carries it across.
//
// WHY THIS EXISTS. Orders currently go site -> WooCommerce -> Wbsync ->
// Unleashed, and that chain broke on 27 August at 09:12 when the domain moved
// and WooCommerce lost its hostname. Of the last 200 sales orders in Unleashed
// exactly one carries a #woo-order reference, and it is next to the test orders
// we already owe a void. So the link is not degraded, it is absent — and the
// fix is to remove the two hops rather than repair them.
//
// LIVE since the WooCommerce cutover (2026-09-15, see lib/orders.ts). It refuses
// to run unless UNLEASHED_WRITE_ENABLED is "true".
import { createHmac, randomUUID } from "node:crypto";
import { getUnleashedMapLive, lookupBySku, type UnleashedEntry } from "@/lib/unleashed";
import type { OrderLine } from "@/lib/order-lines";
import { financeComment, type FinanceSplit } from "@/lib/grenke-finance";
import { resolveBuyerCustomer } from "@/lib/unleashed-customers";

const BASE = "https://api.unleashedsoftware.com";

// Unleashed stores and reconciles ex-GST and applies TaxRate on top, exactly as
// WooCommerce did. Our line prices are GST-INCLUSIVE all the way from the map
// (unleashed.ts multiplies by 1.1 at build time), so they divide back out here.
// This is the same conversion the deleted WooCommerce writer made (in what is
// now lib/order-lines.ts) and the same one that, when it was missing, recorded
// order 490118 at $90.48 against an $86.80 card charge. This is the only copy
// of it left, so it is the only place that fault can come back.
const GST = 1.1;
const TAX_RATE = 0.1;
const XERO_TAX_CODE = "G.S.T.";

/**
 * MELB WHS, the account's default. Overridable for a warehouse move.
 *
 * READ AT CALL TIME, not at import. A `const` here freezes the value into the
 * module the first time it is loaded, which makes the setting silently
 * unchangeable per environment and untestable — the freight test caught exactly
 * that.
 */
const warehouseCode = () => process.env.UNLEASHED_WAREHOUSE_CODE || "MELB WHS";

/**
 * Freight is a LINE, not a shipping method. Unleashed has no equivalent of
 * WooCommerce's shipping_lines, and the ERP already carries freight products in
 * its "Freight & Delivery" and "Other Costs" groups. Which code to use is a
 * finance question, so it is configuration rather than a constant.
 */
const freightCode = () => process.env.UNLEASHED_FREIGHT_CODE || "";

/**
 * A promo code's discount is a line too: MKDISC "Customer Discount" at a
 * negative price, which is how staff already key a discount on a sales order
 * (SO-00000773, SO-00000813). Configurable like freight, defaulting to the code
 * the ERP has.
 */
const discountCode = () => process.env.UNLEASHED_DISCOUNT_CODE || "MKDISC";

// ---------------------------------------------------------------------------
// THE CUSTOMER DECISION
//
// WooCommerce took the buyer's details inline on the order; Unleashed requires
// an existing Customer record. Three ways to answer it:
//
//   "generic"     One account (UNLEASHED_WEB_CUSTOMER_CODE), every web order
//                 against it, the buyer's details in the delivery fields and
//                 Comments. What ran from launch to 2026-11-18. Its cost turned
//                 out to be the invoice: Unleashed syncs it to Xero addressed to
//                 "MasterKraft Website", so a business buyer (TAFE NSW,
//                 SO-00000877) has no correct invoice to be sent.
//
//   "match-email" The buyer's own Customer: matched on email, created when
//                 absent, the shared account only as a fallback. Chosen by
//                 Michael on 2026-11-18. See lib/unleashed-customers.ts.
//
//   "per-order"   A new Customer for every order. Not implemented: it would
//                 duplicate every repeat buyer.
//
// Set by UNLEASHED_CUSTOMER_STRATEGY; anything else means "generic". Quote
// requests always use the shared account: a lead is not a customer yet.
// ---------------------------------------------------------------------------

export type CustomerStrategy = "generic" | "per-order" | "match-email";

export type CustomerRef = { CustomerCode: string } | { Guid: string };

/**
 * Deliberately the same shape as order-lines' OrderAddress, and deliberately not
 * imported from it: an OrderAddress satisfies this structurally, so the caller
 * hands the same object to either backend with no mapping, and this module keeps
 * no dependency on the one it is meant to replace.
 *
 * `email` is optional to match. The route rejects an order without one long
 * before it reaches here, so every reader below simply tolerates its absence
 * rather than pretending it is guaranteed.
 */
export type Billing = {
  first_name?: string;
  last_name?: string;
  company?: string;
  email?: string;
  phone?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
};

export function customerStrategy(): CustomerStrategy {
  const s = process.env.UNLEASHED_CUSTOMER_STRATEGY;
  return s === "per-order" || s === "match-email" ? s : "generic";
}

function webAccount(): CustomerRef {
  const code = process.env.UNLEASHED_WEB_CUSTOMER_CODE;
  // Refuse rather than guess. Writing a web order against an arbitrary trade
  // account is worse than not writing it: it lands in somebody's real ledger.
  if (!code) {
    throw new Error(
      "UNLEASHED_WEB_CUSTOMER_CODE is not set. The generic strategy needs a web " +
        "sales account to exist in Unleashed; it will not create or guess one."
    );
  }
  return { CustomerCode: code };
}

export type CustomerChoice = {
  ref: CustomerRef;
  /** One line for the order's Comments saying how the customer was chosen. */
  note?: string;
};

/**
 * Which Customer the order is written against.
 *
 * Isolated deliberately: the decision above changes only this function and the
 * Comments line it returns. Everything else in the payload is the same whichever
 * way it goes.
 */
export async function resolveCustomer(
  billing: Billing,
  opts: { shipping?: Billing; paymentIntentId?: string; forceWebAccount?: boolean } = {}
): Promise<CustomerChoice> {
  const strategy = customerStrategy();

  if (strategy === "generic" || opts.forceWebAccount) return { ref: webAccount() };

  if (strategy === "match-email") {
    const r = await resolveBuyerCustomer(billing, opts);
    if (r.how === "fallback") {
      return { ref: webAccount(), note: `Customer: booked to the shared web account because ${r.reason}.` };
    }
    return {
      ref: r.ref,
      note:
        r.how === "matched"
          ? `Customer: existing account ${r.code}, matched on email.`
          : `Customer: new account ${r.code}, created for this order.`,
    };
  }

  // "per-order" is deliberately unimplemented: it would duplicate every repeat
  // buyer in a 4,000-row customer master.
  throw new Error(
    `Customer strategy "${strategy}" is not implemented, so the order for ` +
      `${billing.email ?? "an unknown buyer"} was not written. See the decision note in lib/unleashed-orders.ts`
  );
}

// ---------------------------------------------------------------------------

export type CreateUnleashedOrderInput = {
  billing: Billing;
  shipping?: Billing;
  lines: OrderLine[];
  /** Stripe PaymentIntent id, recorded so a payment can be tied to an order. */
  paymentIntentId?: string;
  customerNote?: string;
  /** What the card was actually charged, goods + freight, inc GST. */
  chargedTotal?: number;
  freight?: { amount: number; service?: string; carrier?: string };
  /** A promo code's discount, inc GST. */
  discount?: { code: string; amount: number };
  /** Set when the card paid a GRENKE deposit: the balance is not paid yet. */
  finance?: FinanceSplit;
  /**
   * "web" books it to the shared web account whatever the strategy. Quote
   * requests pass it: a lead is not a customer yet.
   */
  customer?: "buyer" | "web";
  /** Set by createUnleashedOrder: how the customer was chosen, for Comments. */
  bookingNote?: string;
};

export type UnleashedOrderResult = {
  guid: string;
  orderNumber: string;
  status: string;
  total: number;
};

type PayloadLine = Record<string, unknown>;

const LINE_COMMENT_MAX = 200;

const round2 = (n: number) => Math.round(n * 100) / 100;
/** GST-inclusive in, ex-GST out. Four places: Unleashed stores unit prices at 4dp. */
const exGst = (incGst: number) => Math.round((incGst / GST) * 10000) / 10000;

/** Unleashed serialises dates as /Date(ms)/ and accepts ISO on the way in. */
const isoDay = (d: Date) => d.toISOString();

function nameOf(b: Billing): string {
  return [b.first_name, b.last_name].filter(Boolean).join(" ").trim() || b.company || b.email || "";
}

/**
 * The buyer, written where a human will actually read it.
 *
 * Under the shared-account strategy the Customer is "web sales" and says nothing
 * about who bought this, so the details go in Comments. Whoever picks and
 * dispatches the order needs a name and a phone number, and the delivery block
 * alone does not carry the email or the note they left.
 */
export function buildComments(input: CreateUnleashedOrderInput): string {
  const b = input.billing;
  const parts = [
    "Website order.",
    `Buyer: ${nameOf(b)}`,
    b.email ? `Email: ${b.email}` : "",
    b.phone ? `Phone: ${b.phone}` : "",
    b.company ? `Company: ${b.company}` : "",
    input.paymentIntentId ? `Stripe: ${input.paymentIntentId}` : "",
    input.freight && input.freight.amount > 0
      ? `Freight charged: ${input.freight.amount.toFixed(2)} inc GST` +
        `${[input.freight.carrier, input.freight.service].filter(Boolean).join(" ") ? ` (${[input.freight.carrier, input.freight.service].filter(Boolean).join(" ")})` : ""}`
      : "FREIGHT NOT CHARGED — quote before dispatch.",
    input.discount && input.discount.amount > 0
      ? `Promo code ${input.discount.code}: ${input.discount.amount.toFixed(2)} off inc GST`
      : "",
    input.finance ? financeComment(input.finance) : "",
    input.customerNote ? `Customer note: ${input.customerNote}` : "",
    input.bookingNote ?? "",
  ];
  return parts.filter(Boolean).join("\n");
}

/**
 * The SalesOrder body. Pure — no network, no clock beyond the date passed in —
 * so the shape can be tested without an ERP to write to.
 */
export function buildSalesOrderPayload(
  input: CreateUnleashedOrderInput,
  customer: CustomerRef,
  erp: Record<string, UnleashedEntry>,
  opts: { guid: string; now?: Date } = { guid: "" }
): Record<string, unknown> {
  const now = opts.now ?? new Date();
  const ship = input.shipping ?? input.billing;

  const lines: PayloadLine[] = input.lines.map((l, i) => {
    const code = l.sku?.trim();
    const entry = code ? lookupBySku(erp, code) : null;
    // Fail closed, as the re-pricing does: an order line the ERP cannot identify
    // is one the warehouse cannot pick.
    if (!code) throw new Error(`Order line ${i + 1} has no ERP ProductCode`);
    if (!entry) throw new Error(`Order line ${i + 1}: ERP does not know ProductCode ${code}`);

    const unitEx = exGst(l.unitPrice);
    const lineEx = round2(unitEx * l.quantity);
    return {
      LineNumber: i + 1,
      // Guid AND code: the Guid is what Unleashed keys on, the code is what a
      // person reads back. Sending both survives a Guid we failed to cache.
      Product: { ...(entry.guid ? { Guid: entry.guid } : {}), ProductCode: code },
      OrderQuantity: l.quantity,
      UnitPrice: unitEx,
      LineTotal: lineEx,
      DiscountRate: 0,
      TaxRate: TAX_RATE,
      LineTax: round2(lineEx * TAX_RATE),
      XeroTaxCode: XERO_TAX_CODE,
      // A note on the line itself (custom turf's size), where whoever picks or
      // cuts it reads it. Kept short; Unleashed line comments are not essays.
      ...(l.comment?.trim() ? { Comments: l.comment.trim().slice(0, LINE_COMMENT_MAX) } : {}),
    };
  });

  // Freight rides as a line because Unleashed has no shipping_lines. A zero or
  // absent freight charge adds NO line at all rather than a $0 one: on heavy
  // goods a $0 freight line reads as "ship it for nothing", which is how a rig
  // leaves the warehouse unpaid for. The Comments say so in words instead.
  if (input.freight && input.freight.amount > 0) {
    const code = freightCode();
    if (!code) {
      throw new Error(
        "UNLEASHED_FREIGHT_CODE is not set, but this order carries freight. " +
          "Pick a code from the ERP's Freight & Delivery group."
      );
    }
    const unitEx = exGst(input.freight.amount);
    lines.push({
      LineNumber: lines.length + 1,
      Product: { ProductCode: code },
      OrderQuantity: 1,
      UnitPrice: unitEx,
      LineTotal: unitEx,
      DiscountRate: 0,
      TaxRate: TAX_RATE,
      LineTax: round2(unitEx * TAX_RATE),
      XeroTaxCode: XERO_TAX_CODE,
      Comments: [input.freight.carrier, input.freight.service].filter(Boolean).join(" ") || "Freight",
    });
  }

  // The discount, as a negative line with GST, so the order's total is what the
  // card was charged and the invoice shows why.
  if (input.discount && input.discount.amount > 0) {
    const unitEx = -exGst(input.discount.amount);
    lines.push({
      LineNumber: lines.length + 1,
      Product: { ProductCode: discountCode() },
      OrderQuantity: 1,
      UnitPrice: unitEx,
      LineTotal: unitEx,
      DiscountRate: 0,
      TaxRate: TAX_RATE,
      LineTax: round2(unitEx * TAX_RATE),
      XeroTaxCode: XERO_TAX_CODE,
      Comments: `Promo code ${input.discount.code}`,
    });
  }

  const subTotal = round2(lines.reduce((s, l) => s + (l.LineTotal as number), 0));
  const taxTotal = round2(lines.reduce((s, l) => s + (l.LineTax as number), 0));

  return {
    Guid: opts.guid,
    OrderDate: isoDay(now),
    RequiredDate: isoDay(now),
    // Parked is where the one existing web-sourced order sits, and it is the
    // right door: an order arrives for someone to look at, not straight into
    // picking. Changing this changes what the warehouse acts on unprompted.
    OrderStatus: "Parked",
    // Paid by card (a Stripe PaymentIntent on the order): Custom Order Status
    // "Paid", as the portals' paid orders (Michael, 2026-11-30). Unleashed takes
    // a custom status only on a Parked order. A quote request carries no
    // payment, so it stays plain Parked.
    CustomOrderStatus: input.paymentIntentId ? "Paid" : null,
    Customer: customer,
    // Wbsync put the WooCommerce order number here. The payment reference is the
    // equivalent handle now — it is what reconciles a bank line to this order.
    CustomerRef: input.paymentIntentId || "",
    Warehouse: { WarehouseCode: warehouseCode() },
    Comments: buildComments(input),
    DeliveryName: nameOf(ship),
    DeliveryStreetAddress: ship.address_1 || "",
    DeliveryStreetAddress2: ship.address_2 || "",
    DeliverySuburb: ship.city || "",
    // The checkout's one locality field is a suburb, but some Unleashed screens
    // and dispatch labels read City, which was left null (SO-00000858).
    DeliveryCity: ship.city || "",
    DeliveryRegion: ship.state || "",
    DeliveryPostCode: ship.postcode || "",
    DeliveryCountry: ship.country || "Australia",
    Currency: { CurrencyCode: "AUD" },
    ExchangeRate: 1,
    DiscountRate: 0,
    TaxRate: TAX_RATE,
    XeroTaxCode: XERO_TAX_CODE,
    SubTotal: subTotal,
    TaxTotal: taxTotal,
    Total: round2(subTotal + taxTotal),
    SalesOrderLines: lines,
  };
}

/**
 * Reconciliation guard, kept from the WooCommerce path for the same reason: if
 * what we recorded differs from what the card was charged, the customer paid a
 * different number than the ERP believes. Log it loudly, never throw — the
 * payment has already gone through and losing the order is the worse outcome.
 */
export function checkTotalAgainstCharge(total: number, chargedTotal?: number, ref = "") {
  if (typeof chargedTotal !== "number") return;
  const a = Math.round(total * 100);
  const b = Math.round(chargedTotal * 100);
  if (a !== b) {
    console.warn(`[unleashed-order] total mismatch: charged ${b}c but order ${ref} totals ${a}c`);
  }
}

export function ordersEnabled(): boolean {
  return process.env.UNLEASHED_WRITE_ENABLED === "true";
}

/**
 * Create the order. Gated, and deliberately unreferenced until the write scope
 * on the API key is confirmed and the customer strategy is chosen.
 */
export async function createUnleashedOrder(
  input: CreateUnleashedOrderInput
): Promise<UnleashedOrderResult> {
  if (!ordersEnabled()) {
    throw new Error("Unleashed order creation is disabled (UNLEASHED_WRITE_ENABLED)");
  }

  const [erp, customer] = await Promise.all([
    // LIVE, NOT THE MIRROR — this writes the order lines that get invoiced.
    getUnleashedMapLive().catch(() => ({})),
    resolveCustomer(input.billing, {
      shipping: input.shipping,
      paymentIntentId: input.paymentIntentId,
      forceWebAccount: input.customer === "web",
    }),
  ]);

  // OUR Guid, not theirs. Unleashed takes the key from the caller, which makes a
  // retry idempotent in a way the WooCommerce POST never was: the same Guid is
  // the same order, so a timeout that actually succeeded cannot bill twice.
  const guid = randomUUID();
  const body = buildSalesOrderPayload({ ...input, bookingNote: customer.note }, customer.ref, erp, { guid });

  const res = await fetch(`${BASE}/SalesOrders/${guid}`, {
    method: "POST",
    headers: unleashedWriteHeaders(),
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Unleashed SalesOrder create ${res.status}: ${text.slice(0, 300)}`);
  }

  const order = (await res.json()) as {
    Guid?: string;
    OrderNumber?: string;
    OrderStatus?: string;
    Total?: number;
  };
  const total = Number(order.Total ?? body.Total);
  checkTotalAgainstCharge(total, input.chargedTotal, order.OrderNumber ?? guid);

  return {
    guid: order.Guid ?? guid,
    orderNumber: order.OrderNumber ?? "",
    status: order.OrderStatus ?? "Parked",
    total,
  };
}

/**
 * Complete a sales order, which in Unleashed raises and completes an invoice for
 * whatever on it is not yet invoiced. That invoice is what goes to Xero.
 *
 * POST /SalesOrders/{guid}/Complete, from the API's operations list. The docs
 * give no body and no preconditions, and do not say the API invoices the way
 * the UI's Complete does: complete-on-ship.ts reads the invoices back rather
 * than trusting a 200. NOT YET EXERCISED AGAINST THE LIVE ACCOUNT (2026-11-19).
 */
export async function completeSalesOrder(guid: string): Promise<{ status: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(guid)) throw new Error(`not an order Guid: ${guid}`);
  const res = await fetch(`${BASE}/SalesOrders/${guid}/Complete`, {
    method: "POST",
    headers: unleashedWriteHeaders(),
    body: "{}",
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Unleashed SalesOrder complete ${res.status}: ${text.slice(0, 300)}`);
  }
  const order = (await res.json().catch(() => ({}))) as { OrderStatus?: string };
  return { status: order.OrderStatus ?? null };
}

// Signing lives here rather than being exported from unleashed.ts because a POST
// signs the QUERY STRING, which is empty on this endpoint — the body is not part
// of the signature. Confirmed against the API's own docs; the first live write
// should be checked against a 403 before anything is wired to it.
function unleashedWriteHeaders(): Record<string, string> {
  const sig = createHmac("sha256", process.env.UNLEASHED_API_KEY ?? "")
    .update("", "utf8")
    .digest("base64");
  return {
    "api-auth-id": process.env.UNLEASHED_API_ID ?? "",
    "api-auth-signature": sig,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}
