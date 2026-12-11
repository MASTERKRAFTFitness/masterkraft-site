// WEBSITE-ONLY PRICING, set by hand, for masterkraft.com and nothing else.
//
// Unleashed's DefaultSellPrice is the price everywhere: quotes, the partner
// portals, the catalogues. These two lists change what the PUBLIC SITE charges
// without touching it (Michael, 2026-12-10: "website only").
//
// Both are keyed by Unleashed ProductCode, upper case, and both are
// GST-INCLUSIVE, the same as the price a shopper sees.
//
// THE SERVER APPLIES THEM, NEVER THE BROWSER. The price override is applied
// where the ERP price enters the site (lib/unleashed), so cards, product pages,
// the cart, the payment intent and the merchant feed all agree. The freight
// allowance is applied in quoteFreightForRefs, which both the freight quote and
// the payment intent go through, so what the checkout shows is what is charged.

// KEY BOTH CODES. The old website code (SCSTAR03) is an alias of the Unleashed
// code (C2SKIERG), and a cart line can carry either.

/**
 * The SkiErg is the cheapest in Australia at $1,650, tied with Rogue, Alphafit
 * and Iron Edge; the next up is Kinta at $1,950. Priced at $1,899 with $200 off
 * its freight instead (Michael, 2026-12-10). Dropped to $1,699, keeping the
 * $200 freight allowance (Michael, 2026-12-11).
 */
export const WEB_PRICE_OVERRIDES: Readonly<Record<string, number>> = {
  C2SKIERG: 1699, // Concept2 SkiErg PM5 - the Unleashed code
  SCSTAR03: 1699, // the same SkiErg under its old website code
};

/** Taken off the freight for each unit in the cart. Freight never goes below $0. */
export const FREIGHT_ALLOWANCES: Readonly<Record<string, number>> = {
  C2SKIERG: 200, // Concept2 SkiErg PM5 - the Unleashed code
  SCSTAR03: 200, // the same SkiErg under its old website code
};

/** The GST-inclusive price the site charges for a code, given the ERP's. */
export function webPrice(code: string | undefined, erpIncGst: number): number {
  const override = code ? WEB_PRICE_OVERRIDES[code.trim().toUpperCase()] : undefined;
  return override && override > 0 ? override : erpIncGst;
}

/** The freight discount one unit of a code earns, for the product page. 0 = none. */
export function freightAllowanceFor(code: string | undefined): number {
  return code ? FREIGHT_ALLOWANCES[code.trim().toUpperCase()] ?? 0 : 0;
}

/** The freight discount a cart earns, in dollars inc GST. */
export function freightAllowance(items: { sku: string; quantity: number }[]): number {
  let total = 0;
  for (const i of items) {
    const per = FREIGHT_ALLOWANCES[i.sku.trim().toUpperCase()] ?? 0;
    total += per * Math.max(0, Math.floor(i.quantity));
  }
  return Math.round(total * 100) / 100;
}

/** Every option's price less the allowance, floored at $0. */
export function applyFreightAllowance<T extends { price: number }>(options: T[], allowance: number): T[] {
  if (!(allowance > 0)) return options;
  return options.map((o) => ({ ...o, price: Math.max(0, Math.round((o.price - allowance) * 100) / 100) }));
}
