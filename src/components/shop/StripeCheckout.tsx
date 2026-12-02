"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { getStripe } from "@/lib/stripe-client";
import { useCart, type CartItem } from "@/components/cart/CartProvider";
import { trackLead, trackPurchase } from "@/lib/analytics";
import { freightMessage, quotesAutomatically } from "@/lib/freight-message";
import StoppingQuestion from "@/components/shop/StoppingQuestion";
import { useLeaveIntent } from "@/components/shop/useLeaveIntent";
import { HoneypotField, guardValues, useFillTimer } from "@/components/forms/guard";
import { readAdClick } from "@/lib/ad-click";
import { FINANCE_TERM_MONTHS, financeSplit, type FinanceSplit } from "@/lib/grenke-finance";

const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const fieldClass =
  "w-full px-4 py-3 border border-line bg-white text-ink placeholder:text-ash/70 focus:outline-none focus:border-accent transition-colors";

const AU_STATES = ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"];

type Billing = {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  company: string;
  address_1: string;
  city: string;
  state: string;
  postcode: string;
  country: string;
};

// The ONE place a cart becomes server refs, and it feeds both the freight quote
// and the payment intent — so a field dropped here is dropped from both.
//
// sku is the ERP ProductCode. The server re-prices and re-measures from it, and
// for a size the old store never listed it is the ONLY handle: those carry
// productId 0, which resolves to nothing on its own.
function refsFrom(items: CartItem[]) {
  return items.map((i) => ({
    productId: i.productId ?? i.id,
    variationId: i.variationId,
    quantity: i.qty,
    sku: i.sku,
  }));
}

// One id per cart, kept across reloads, so every step of the same checkout
// lands on the same follow-up row (lib/checkout-leads). Cleared once paid.
// Storage can throw (private mode, blocked site data); a fresh id per mount is
// the harmless fallback - at worst one checkout becomes two rows.
const CHECKOUT_ID_KEY = "mk-checkout-id";
function checkoutIdFor(): string {
  const fresh = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  try {
    const kept = localStorage.getItem(CHECKOUT_ID_KEY);
    if (kept) return kept;
    const id = fresh();
    localStorage.setItem(CHECKOUT_ID_KEY, id);
    return id;
  } catch {
    return fresh();
  }
}
export function forgetCheckoutId() {
  try {
    localStorage.removeItem(CHECKOUT_ID_KEY);
    sessionStorage.removeItem(DETAILS_KEY);
  } catch {
    /* nothing to forget */
  }
}

// KEPT WHILE THEY SHOP ON (Michael, 2026-11-30). The form and the freight
// quote lived only in this component, so a customer who calculated freight,
// went back for one more thing and returned found an empty form and no
// freight. What they typed and what it was quoted at are kept here, for the
// tab only (sessionStorage: an address should not outlive the visit on a
// shared computer), and cleared with the checkout id once paid or quoted.
//
// The quote is restored only for the cart it was quoted for (`cartKey`). A
// cart that changed gets the address back and a fresh quote, never the old
// price. Either way payment-intent re-prices freight before anything is charged.
const DETAILS_KEY = "mk-checkout-details";
type FreightChoice = { id: string; carrier: string; service: string; price: number };
type SavedQuote = {
  cartKey: string;
  freight: { service: string; carrier: string; price: number } | null;
  serviceId?: string;
  /** The options the customer could choose between when this was quoted. */
  options?: FreightChoice[];
  required: boolean;
  reason: string | null;
};
type SavedDetails = { billing: Billing; reminder: boolean; quote?: SavedQuote };
function readDetails(): SavedDetails | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(DETAILS_KEY) ?? "null");
    return d && typeof d.billing === "object" ? d : null;
  } catch {
    return null;
  }
}
function writeDetails(d: SavedDetails) {
  try {
    sessionStorage.setItem(DETAILS_KEY, JSON.stringify(d));
  } catch {
    /* only a convenience */
  }
}

// Who is paying, kept for the length of the tab so /checkout/complete can offer
// the Google Customer Reviews survey after an Afterpay or Zip round trip. The
// server never hands an address back to whoever holds an intent id.
const BUYER_KEY = "mk-paying-buyer";
function rememberBuyer(buyer: PaidBuyer) {
  try {
    sessionStorage.setItem(BUYER_KEY, JSON.stringify(buyer));
  } catch {
    /* the review offer is optional */
  }
}
export function recallBuyer(): PaidBuyer | null {
  try {
    const b = JSON.parse(sessionStorage.getItem(BUYER_KEY) ?? "null");
    return typeof b?.email === "string" && typeof b?.state === "string" ? b : null;
  } catch {
    return null;
  }
}

type OrderRef = { productId: number; variationId?: number; quantity: number; sku?: string };

/** What the confirmation screen needs to offer the Google Customer Reviews survey. */
export type PaidBuyer = { email: string; state: string };

export default function StripeCheckout({
  onPaid,
  onQuoted,
}: {
  onPaid?: (orderNumber: string, buyer: PaidBuyer, finance: FinanceSplit | null) => void;
  // Called when freight could not be priced and the cart went to the team as a
  // quote - automatically, or from the button. Called BEFORE the cart is
  // cleared, for the same reason as onPaid: clearing unmounts this component, so
  // the page owns the thank-you screen, and needs the email to say where the
  // freight price is going.
  onQuoted?: (quote: { email: string }) => void;
}) {
  const { items, subtotal, lock, unlock, clear } = useCart();
  const [checkoutId] = useState(checkoutIdFor);
  const formRef = useRef<HTMLFormElement>(null);
  const elapsed = useFillTimer();
  // The quote fallback, for when freight cannot be priced (see below).
  const [quoteSending, setQuoteSending] = useState(false);
  // True while a quote is going out on its own, without the button - see
  // quotesAutomatically. Changes the notice from "request a quote" to "sending".
  const [autoQuoting, setAutoQuoting] = useState(false);
  const [phase, setPhase] = useState<"details" | "payment">("details");
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  // Snapshot of the cart taken when the PaymentIntent was created. The order is
  // created from THIS, not the live cart, so nothing the customer does mid-payment
  // can desync what they pay from what the order records.
  const [orderRefs, setOrderRefs] = useState<OrderRef[]>([]);
  // The authoritative total the PaymentIntent was created for (server-repriced).
  // This is what Stripe actually charges — always display THIS, never the cart
  // subtotal, which can be stale relative to live Unleashed pricing.
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  // Goods only, as repriced by the server. Kept apart from `serverTotal` (which
  // includes freight) so "your cart price changed" can mean only that.
  const [serverGoods, setServerGoods] = useState<number | null>(null);
  // Freight, as priced by the SERVER. `freight` is what will be charged;
  // `freightOptions` is what the customer may choose between. A null `freight`
  // with `freightRequired` false means Australia Post is not configured yet, so
  // freight is confirmed on quote - it is never, ever "free".
  const [freight, setFreight] = useState<{ service: string; carrier: string; price: number } | null>(null);
  const [freightServiceId, setFreightServiceId] = useState<string | undefined>(undefined);
  const [freightOptions, setFreightOptions] = useState<FreightChoice[]>([]);
  const [freightRequired, setFreightRequired] = useState(false);
  // FREIGHT IS QUOTED IN ITS OWN STEP NOW (Michael, 2026-09-06). It used to be
  // quoted and charged behind one button, so the first time a customer saw the
  // delivery cost was the screen where they were asked for a card. They now
  // press Calculate Freight, see the price in the summary, and only then get a
  // Continue to Payment button.
  //
  // `quoted` means "the freight shown belongs to what is in the form RIGHT NOW".
  // Any edit to the form clears it, because a price quoted for one address must
  // never be the price charged for another.
  const [quoted, setQuoted] = useState(false);
  const [freightReason, setFreightReason] = useState<string | null>(null);
  // "Anything stopping you?" answered, so it is not put in front of them again
  // as they leave. See useLeaveIntent.
  const [answered, setAnswered] = useState(false);
  const [billing, setBilling] = useState<Billing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A promo code, as /api/promo/check accepted it. Display only: the server
  // judges it again when the payment is created (lib/promo-codes).
  const [promoInput, setPromoInput] = useState("");
  const [promo, setPromo] = useState<{ code: string; discount: number; minSpendOver: number } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoChecking, setPromoChecking] = useState(false);
  // The code stays applied if the cart drops under its minimum, but takes
  // nothing off and says why, rather than vanishing.
  const promoActive = promo !== null && subtotal > promo.minSpendOver;
  const discount = promoActive ? Math.min(promo.discount, subtotal) : 0;
  // GRENKE FINANCE (2026-11-23), for orders of $5,000 inc GST or more: a 20% deposit by
  // card today, the rest leased through GRENKE - see lib/grenke-finance. The
  // figures shown before payment are worked out here from the same total as the
  // summary; once the intent exists, the server's figures replace them.
  const [payWith, setPayWith] = useState<"full" | "grenke">("full");
  const [serverFinance, setServerFinance] = useState<FinanceSplit | null>(null);
  const shownTotal = subtotal - discount + (freight?.price ?? 0);
  const financeOffer = financeSplit(shownTotal);
  const financing = payWith === "grenke" && financeOffer !== null;

  // Safety net: never leave the cart locked if the customer navigates away
  // mid-payment (unmount) without going back or completing.
  useEffect(() => unlock, [unlock]);

  // PRICED BEFORE THEY ASK (2026-11-11). A live carrier quote takes 4-15s, most
  // of it Easyship, and the customer used to spend all of it watching
  // "Calculating…". Once suburb, state and postcode are in, the same question is
  // asked quietly in the background, so the server's freight cache already
  // holds the answer when Calculate Freight is pressed.
  //
  // A PROBE, NOT A QUOTE. No checkoutId and no contact go with it, so it records
  // no lead, and it never sends the automatic quote - that still happens only
  // behind the button, in calculateFreight. The answer is not shown either: the
  // price on screen always comes from the button's own call.
  const probe = useRef<{ key: string; done: Promise<unknown> } | null>(null);
  const probeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (probeTimer.current) clearTimeout(probeTimer.current);
  }, []);
  // Freight was quoted AND there is something to charge for. When freight is
  // required but could not be priced there is no card path, so the button stays
  // on Calculate Freight and the message below explains why.
  const canContinue = quoted && !(freightRequired && !freight);
  // Seconds spent on the current freight calculation, for the progress line
  // under the button. Only the calculation: Continue to Payment is quick.
  const calculating = phase === "details" && loading && !canContinue;
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (!calculating) return;
    const started = Date.now();
    const tick = setInterval(() => setWaited(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => {
      clearInterval(tick);
      setWaited(0);
    };
  }, [calculating]);
  const progress = !calculating
    ? null
    : waited >= 8
      ? "Still checking. Some carriers take up to 15 seconds to answer, so please keep this page open."
      : waited >= 3
        ? "Checking live rates with our carriers…"
        : null;
  const { leaving, dismiss } = useLeaveIntent(checkoutId, phase === "details" && quoted && !answered);
  const leavePanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!leaving) return;
    leavePanelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [leaving, dismiss]);
  const freightNotice = !quoted || !freightRequired || freight
    ? null
    : autoQuoting
      ? "This order ships as freight rather than parcel post, so we price delivery per order. Sending your details to our team now…"
      : freightMessage(freightReason ?? undefined);

  /** Everything the customer typed, in the shape both calls below want. */
  function billingFrom(form: HTMLFormElement): Billing {
    const f = new FormData(form);
    return {
      first_name: String(f.get("first_name") ?? ""),
      last_name: String(f.get("last_name") ?? ""),
      email: String(f.get("email") ?? ""),
      phone: String(f.get("phone") ?? ""),
      company: String(f.get("company") ?? ""),
      address_1: String(f.get("address_1") ?? ""),
      city: String(f.get("city") ?? ""),
      state: String(f.get("state") ?? ""),
      postcode: String(f.get("postcode") ?? ""),
      country: "AU",
    };
  }

  // line1 is here for Easyship, whose schema requires a street on both ends. The
  // SAME object goes to the quote call and to payment-intent, so the price shown
  // and the price charged are quoted from identical inputs.
  const deliveryFrom = (b: Billing) => ({
    line1: b.address_1,
    city: b.city,
    state: b.state,
    postcode: b.postcode,
    country: "Australia",
  });

  /** The probe's request body, or null until the address is complete enough to price. */
  function probeFor(b: Billing) {
    if (!b.city.trim() || !b.state || !/^\d{4}$/.test(b.postcode.trim())) return null;
    return { items: refsFrom(items), delivery: deliveryFrom(b), prefetch: true };
  }

  function startProbe() {
    const form = formRef.current;
    const body = form ? probeFor(billingFrom(form)) : null;
    if (!body) return;
    const key = JSON.stringify(body);
    if (probe.current?.key === key) return;
    probe.current = {
      key,
      done: fetch("/api/freight/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null),
    };
  }

  function onFormChange() {
    invalidateQuote();
    if (probeTimer.current) clearTimeout(probeTimer.current);
    probeTimer.current = setTimeout(() => {
      saveDetails();
      startProbe();
    }, 600);
  }

  /** The form as typed, and the quote if one stands for this cart - see DETAILS_KEY. */
  function saveDetails(quote?: SavedQuote) {
    const form = formRef.current;
    if (!form) return;
    writeDetails({
      billing: billingFrom(form),
      reminder: new FormData(form).get("cart_reminder") === "on",
      quote,
    });
  }

  /** Step one: price the delivery and show it, charging nothing. */
  async function calculateFreight(b: Billing, { autoQuote = true }: { autoQuote?: boolean } = {}) {
    // A probe still waiting on its timer is now pointless: this call asks the
    // same question. One already in flight for this same address is waited
    // for, so this call is answered from the warm cache rather than asking the
    // carriers a second time.
    if (probeTimer.current) clearTimeout(probeTimer.current);
    const body = probeFor(b);
    if (body && probe.current?.key === JSON.stringify(body)) await probe.current.done;
    const fq = await fetch("/api/freight/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: refsFrom(items),
        delivery: deliveryFrom(b),
        serviceId: freightServiceId,
        // For following up if they leave now - see lib/checkout-leads. The
        // server prices from `items` above, never from these.
        checkoutId,
        contact: {
          name: `${b.first_name} ${b.last_name}`.trim(),
          email: b.email,
          phone: b.phone,
          company: b.company,
        },
        cart: items.map((i) => ({ sku: i.sku, name: i.name, qty: i.qty, price: i.price })),
        subtotal,
        reminderOptIn: formRef.current ? new FormData(formRef.current).get("cart_reminder") === "on" : false,
        // The Google ad click they landed from, if any - see lib/ad-click.
        adClick: readAdClick(),
      }),
    })
      .then((r) => r.json())
      .catch(() => null);
    if (!fq) throw new Error("We couldn't calculate delivery just now. Please try again.");
    setFreightRequired(Boolean(fq.required));
    setFreightReason(fq.reason ?? null);
    // The server returns a short list (lib/freight selectOptions), cheapest
    // first, and `selected` is the one this customer chose, or the cheapest.
    // The chooser under the address switches between them (2026-12-02).
    const options: FreightChoice[] = Array.isArray(fq.options)
      ? fq.options.map((o: FreightChoice) => ({ id: o.id, carrier: o.carrier, service: o.service, price: o.price }))
      : [];
    setFreightOptions(options);
    if (fq.selected?.id) setFreightServiceId(fq.selected.id);
    const priced = fq.selected
      ? { service: fq.selected.service, carrier: fq.selected.carrier, price: fq.selected.price }
      : null;
    setFreight(priced);
    setQuoted(true);
    saveDetails({
      cartKey: JSON.stringify(refsFrom(items)),
      freight: priced,
      serviceId: fq.selected?.id ?? freightServiceId,
      options,
      required: Boolean(fq.required),
      reason: fq.reason ?? null,
    });
    // A cart only a person can price goes to them now, rather than waiting on a
    // button the customer has shown they will not press. See quotesAutomatically.
    if (autoQuote && fq.required && !fq.selected && quotesAutomatically(fq.reason)) {
      setAutoQuoting(true);
      try {
        await sendQuote(b, fq.reason, true);
      } finally {
        setAutoQuoting(false);
      }
    }
  }

  /** Step two: create the PaymentIntent for the freight already on screen. */
  async function startPayment(b: Billing) {
    const refs = refsFrom(items);
    const delivery = deliveryFrom(b);
    const res = await fetch("/api/payment-intent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // billing and anonId are stored on the intent, so an Afterpay or Zip
      // payment can become an order without this page - see lib/order-intent.
      body: JSON.stringify({
        items: refs,
        delivery,
        freightServiceId,
        checkoutId,
        billing: b,
        promoCode: promoActive ? promo.code : undefined,
        finance: financing ? "grenke" : undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      // The code no longer applies (already used with this email, say). Take it
      // off so the next press of Continue pays full price knowingly.
      if (data.promo === false) {
        setPromo(null);
        setPromoError(data.error ?? null);
      }
      if (data.finance === false) setPayWith("full");
      throw new Error(data.error || "Could not start payment.");
    }
    setBilling(b);
    setOrderRefs(refs);
    setClientSecret(data.clientSecret);
    setServerTotal(typeof data.amount === "number" ? data.amount : null);
    setServerGoods(typeof data.goodsTotal === "number" ? data.goodsTotal : null);
    setFreight(data.freight ?? null);
    setServerFinance(data.finance ?? null);
    setPhase("payment");
    lock(); // freeze the cart while this payment is in flight
  }

  // Back from shopping: put the form back, then the freight. The fields are
  // uncontrolled, so they are filled directly; that fires no change event, so
  // nothing here invalidates the quote it is about to restore.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const saved = readDetails();
    const form = formRef.current;
    if (!saved || !form) return;
    for (const [name, value] of Object.entries(saved.billing)) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = value;
    }
    const reminder = form.elements.namedItem("cart_reminder");
    if (reminder instanceof HTMLInputElement) reminder.checked = saved.reminder;
    const q = saved.quote;
    if (!q) return;
    if (q.cartKey === JSON.stringify(refsFrom(items))) {
      // Restoring state saved by this component, from storage the server
      // cannot read - the same reasoning as CartProvider's hydration.
      /* eslint-disable react-hooks/set-state-in-effect */
      setFreight(q.freight);
      setFreightServiceId(q.serviceId);
      setFreightOptions(q.options ?? []);
      setFreightRequired(q.required);
      setFreightReason(q.reason);
      setQuoted(true);
      /* eslint-enable react-hooks/set-state-in-effect */
      return;
    }
    // The cart changed while they shopped, so the old price is wrong. Price the
    // new cart for the same address, as if they had pressed the button - but
    // send nothing to the team unasked; that still needs the button.
    setLoading(true);
    calculateFreight(saved.billing, { autoQuote: false })
      .catch((err) => setError(err instanceof Error ? err.message : "Something went wrong."))
      .finally(() => setLoading(false));
    // Once, on mount, for the cart this checkout opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b = billingFrom(e.currentTarget);
    setLoading(true);
    setError(null);
    try {
      if (canContinue) await startPayment(b);
      else await calculateFreight(b);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  /**
   * THE WAY OUT when freight cannot be priced. The notice has always said
   * "request a quote", but this form had no quote button - the only button left
   * was Calculate Freight, which asks the same question again and gets the same
   * answer. A customer who had typed every detail and wanted to buy was left
   * with nothing to press. This sends what they already typed, and the cart,
   * through the ordinary quote route, so the team receives it like any other.
   */
  async function requestQuote() {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    setError(null);
    try {
      await sendQuote(billingFrom(form), freightReason, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  /**
   * Send the cart and what the customer typed through the ordinary quote route,
   * so the team receives it like any other. Throws on failure, leaving the
   * manual button on screen as the way to try again.
   *
   * `freightQuote` tells the route this customer is waiting on a delivery price,
   * which is what their acknowledgement email and the team's subject line say.
   */
  async function sendQuote(b: Billing, reason: string | null | undefined, automatic: boolean) {
    const form = formRef.current;
    setQuoteSending(true);
    try {
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact: {
            name: `${b.first_name} ${b.last_name}`.trim(),
            email: b.email,
            phone: b.phone,
            company: b.company,
            location: [b.address_1, b.city, b.state, b.postcode].filter(Boolean).join(", "),
            notes:
              `From the card checkout: freight could not be priced automatically${reason ? ` (${reason})` : ""}.` +
              (automatic ? " Sent without the customer pressing Request a Quote." : "") +
              (promoActive ? ` Promo code ${promo.code} applied (${aud.format(discount)} off), please honour it on the quote.` : ""),
          },
          items: items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, price: i.price, sku: i.sku })),
          subtotal,
          checkoutId,
          freightQuote: true,
          adClick: readAdClick(),
          ...guardValues(form ? new FormData(form) : new FormData(), elapsed()),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Something went wrong.");
      if (data.accepted) {
        trackLead(subtotal, items.length, b.email);
      }
      forgetCheckoutId();
      onQuoted?.({ email: b.email });
      clear();
    } finally {
      setQuoteSending(false);
    }
  }

  async function applyPromo() {
    const code = promoInput.trim();
    if (!code) return;
    setPromoChecking(true);
    setPromoError(null);
    try {
      const email = formRef.current ? String(new FormData(formRef.current).get("email") ?? "") : "";
      const res = await fetch("/api/promo/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, items: refsFrom(items), email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPromoError(data.error || "That code isn't valid.");
        return;
      }
      setPromo({ code: data.code, discount: data.discount, minSpendOver: data.minSpendOver });
      setPromoInput("");
    } catch {
      setPromoError("We couldn't check that code just now. Please try again.");
    } finally {
      setPromoChecking(false);
    }
  }

  // A quote belongs to the address it was quoted for. Any edit throws it away
  // rather than letting a stale price sit above a changed postcode.
  function invalidateQuote() {
    if (!quoted) return;
    setQuoted(false);
    setFreight(null);
    setFreightReason(null);
    setFreightServiceId(undefined);
    setFreightOptions([]);
    setServerTotal(null);
  }

  // The customer picks another freight option. Display only: the server prices
  // the chosen id again when the payment is created (payment-intent/route.ts),
  // so the browser never decides what is charged. Choosing does NOT clear the
  // quote, because the address it was priced for has not changed.
  function chooseFreight(o: FreightChoice) {
    setFreightServiceId(o.id);
    const priced = { service: o.service, carrier: o.carrier, price: o.price };
    setFreight(priced);
    saveDetails({
      cartKey: JSON.stringify(refsFrom(items)),
      freight: priced,
      serviceId: o.id,
      options: freightOptions,
      required: freightRequired,
      reason: freightReason,
    });
  }

  return (
    <div className="grid lg:grid-cols-[1.4fr_1fr] gap-12">
      <div>
        {/* GRENKE UP FRONT (Michael, 2026-11-30): the choice used to appear only
            after freight was priced, at the foot of the form, so it was easy to
            miss. It now leads the checkout as soon as the cart qualifies; the
            figures follow the total, freight included once it is priced. It
            sits outside the form on purpose: a form change clears the freight
            quote, and choosing how to pay should not. */}
        {phase === "details" && financeOffer && (
          <fieldset id="pay-with" className="mb-10 scroll-mt-28">
            <legend className="font-display uppercase tracking-wide text-lg mb-4">How would you like to pay?</legend>
            <div className="grid sm:grid-cols-2 gap-4">
              <label
                className={`relative flex items-start gap-3 border-2 px-4 py-4 cursor-pointer transition-colors ${
                  payWith === "grenke" ? "border-accent bg-accent/5" : "border-line hover:border-ink"
                }`}
              >
                <input
                  type="radio"
                  name="pay_with"
                  checked={payWith === "grenke"}
                  onChange={() => setPayWith("grenke")}
                  className="mt-[5px] h-4 w-4 flex-none accent-accent"
                />
                <span>
                  <span className="block text-xs font-mono uppercase tracking-widest text-accent-600">
                    GRENKE lease finance
                  </span>
                  <span className="block mt-1 text-2xl font-semibold text-ink">
                    {aud.format(financeOffer.weekly)}
                    <span className="text-sm font-normal text-ash">/week ex GST</span>
                  </span>
                  <span className="block text-xs text-ash mt-1 leading-relaxed">
                    {aud.format(financeOffer.deposit)} deposit today (20%), then a lease for the remaining{" "}
                    {aud.format(financeOffer.balance)} over {FINANCE_TERM_MONTHS} months. For businesses,
                    subject to approval. We call you to arrange it.
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-3 border-2 px-4 py-4 cursor-pointer transition-colors ${
                  payWith === "full" ? "border-ink" : "border-line hover:border-ink"
                }`}
              >
                <input
                  type="radio"
                  name="pay_with"
                  checked={payWith === "full"}
                  onChange={() => setPayWith("full")}
                  className="mt-[5px] h-4 w-4 flex-none accent-accent"
                />
                <span>
                  <span className="block text-xs font-mono uppercase tracking-widest text-ash">Pay in full</span>
                  <span className="block mt-1 text-2xl font-semibold text-ink">{aud.format(financeOffer.orderTotal)}</span>
                  <span className="block text-xs text-ash mt-1 leading-relaxed">
                    By card or digital wallet{freight ? ", freight included" : ". Plus freight, priced from your address below"}.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
        )}
        {phase === "details" && (
          <form ref={formRef} onSubmit={onSubmit} onChange={onFormChange} className="relative space-y-4">
            <h2 className="font-display uppercase tracking-wide text-lg mb-2">Billing & Delivery</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <input name="first_name" required aria-label="First name" placeholder="First name" className={fieldClass} />
              <input name="last_name" required aria-label="Last name" placeholder="Last name" className={fieldClass} />
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <input name="email" required type="email" aria-label="Email" placeholder="Email" className={fieldClass} />
              <input name="phone" required aria-label="Phone" placeholder="Phone" className={fieldClass} />
            </div>
            {/* UNTICKED, AND IT STAYS THAT WAY. A tick is the shopper's consent to
                the one reminder email (lib/cart-reminders); a pre-ticked
                box would not be. Changing it clears the freight quote like any
                other field, so the choice is re-sent before payment and an
                untick always reaches the server before the email could.

                SAYS EXACTLY WHAT THEY GET (2026-11-04). It was one grey line
                that read like small print, and few ticked it. The words "Email
                me my cart if I don't finish" stay as they are, because the
                reminder quotes them back as the reason it was sent; the line
                under them is what consent covers, and is true of
                lib/cart-reminders: one email, from about an hour later, never
                overnight, with an unsubscribe. */}
            <label className="flex items-start gap-3 border border-line px-4 py-3 text-sm text-ink cursor-pointer">
              <input type="checkbox" name="cart_reminder" className="mt-[3px] h-4 w-4 flex-none accent-accent" />
              <span>
                <span className="font-medium">Email me my cart if I don&apos;t finish</span>
                <span className="block text-xs text-ash mt-0.5">
                  One email with your cart, about an hour after you leave
                  (or next morning if it&apos;s late). No newsletters.
                </span>
              </span>
            </label>
            {/* GRENKE leases to businesses: /api/payment-intent refuses finance without a company name. */}
            <input
              name="company"
              required={financing}
              aria-label={financing ? "Company / gym name (required for GRENKE)" : "Company / gym name (optional)"}
              placeholder={financing ? "Company / gym name (required for GRENKE)" : "Company / gym name (optional)"}
              className={fieldClass}
            />
            <input name="address_1" required aria-label="Delivery address" placeholder="Delivery address" className={fieldClass} />
            <div className="grid sm:grid-cols-3 gap-4">
              <input name="city" required aria-label="Suburb" placeholder="Suburb" className={fieldClass} />
              <select name="state" required defaultValue="" className={fieldClass}>
                <option value="" disabled>
                  State
                </option>
                {AU_STATES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <input name="postcode" required aria-label="Postcode" placeholder="Postcode" className={fieldClass} />
            </div>
            {/* FREIGHT CHOICE (2026-12-02). Shown once the address is priced
                and there is more than one option. Its change events stop here,
                because the form treats any change as a new address and would
                throw the quote away. */}
            {quoted && freight && freightOptions.length > 1 && (
              <fieldset onChange={(e) => e.stopPropagation()} className="space-y-2">
                <legend className="font-display uppercase tracking-wide text-sm mb-2">Choose your delivery</legend>
                {freightOptions.map((o, i) => {
                  const checked = (freightServiceId ?? freightOptions[0].id) === o.id;
                  return (
                    <label
                      key={o.id}
                      className={`flex items-center gap-3 border-2 px-4 py-3 cursor-pointer transition-colors ${
                        checked ? "border-ink" : "border-line hover:border-ink"
                      }`}
                    >
                      <input
                        type="radio"
                        name="freight_option"
                        checked={checked}
                        onChange={() => chooseFreight(o)}
                        className="h-4 w-4 flex-none accent-accent"
                      />
                      <span className="flex-1 text-sm text-ink">
                        {[o.carrier, o.service].filter(Boolean).join(" ")}
                        {i === 0 && <span className="ml-2 text-[11px] font-mono uppercase tracking-widest text-ash">Cheapest</span>}
                      </span>
                      <span className="font-mono text-sm">{aud.format(o.price)}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            {(error || freightNotice) && (
              <p className="text-accent-600 text-sm">{error ?? freightNotice}</p>
            )}
            <HoneypotField />
            {freightNotice ? (
              // Freight could not be priced, so there is no card path. Offer the
              // quote, and keep Calculate Freight as the secondary action for a
              // customer who wants to correct the address and try again.
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={requestQuote}
                  disabled={quoteSending || loading}
                  className="btn btn-accent w-full sm:w-auto disabled:opacity-60"
                >
                  {quoteSending ? "Sending…" : "Request a Quote"} <span aria-hidden>→</span>
                </button>
                <button type="submit" disabled={loading || quoteSending} className="btn btn-out !text-ink w-full sm:w-auto disabled:opacity-60">
                  {loading ? (autoQuoting ? "Sending…" : "Calculating…") : "Recalculate Freight"}
                </button>
              </div>
            ) : (
            <button type="submit" disabled={loading} className="btn btn-accent w-full sm:w-auto disabled:opacity-60">
              {loading
                ? canContinue
                  ? "…"
                  : "Calculating…"
                : canContinue
                  ? "Continue to Payment"
                  : "Calculate Freight"}{" "}
              <span aria-hidden>→</span>
            </button>
            )}
            <p aria-live="polite" className="text-xs text-ash empty:hidden">
              {progress}
            </p>
            {canContinue && (
              <p className="text-xs text-ash">
                Delivery is priced for the address above. Change any detail and it is
                recalculated before you pay.
              </p>
            )}
          </form>
        )}

        {/* After the freight quote, whatever it said. Keyed on the checkout so
            a fresh checkout starts unanswered.

            BEFORE YOU GO. When they look to be leaving (useLeaveIntent), the
            SAME question is lifted into a dialog over the page, by restyling
            the two wrappers rather than rendering a second copy: the question
            keeps its place in the tree, so an answer or a half-typed note
            carries across, and closing the dialog puts it back below the form. */}
        {phase === "details" && quoted && (
          <div
            className={leaving ? "fixed inset-0 z-[70] flex items-center justify-center bg-ink/50 p-4" : ""}
            onClick={leaving ? (e) => e.target === e.currentTarget && dismiss() : undefined}
          >
            <div
              ref={leavePanelRef}
              tabIndex={-1}
              role={leaving ? "dialog" : undefined}
              aria-modal={leaving || undefined}
              aria-labelledby={leaving ? "stopping-question" : undefined}
              className={leaving ? "relative w-full max-w-lg bg-white p-6 shadow-xl outline-none [&>section]:mt-0" : ""}
            >
              {leaving && (
                <p className="font-display uppercase tracking-wide text-lg mb-4 pr-8">Before you go</p>
              )}
              <StoppingQuestion
                key={checkoutId}
                checkoutId={checkoutId}
                onRequestQuote={
                  freightNotice
                    ? undefined
                    : () => {
                        dismiss();
                        requestQuote();
                      }
                }
                onAnswered={() => setAnswered(true)}
              />
              {leaving && (
                <button
                  type="button"
                  onClick={dismiss}
                  aria-label="Close"
                  className="absolute top-3 right-3 h-8 w-8 text-xl leading-none text-ash hover:text-ink"
                >
                  ×
                </button>
              )}
            </div>
          </div>
        )}

        {phase === "payment" && clientSecret && billing && (
          <Elements
            stripe={getStripe()}
            options={{ clientSecret, appearance: { theme: "flat", variables: { colorPrimary: "#c73e37" } } }}
          >
            <PayForm
              billing={billing}
              orderRefs={orderRefs}
              checkoutId={checkoutId}
              finance={serverFinance}
              subtotal={subtotal}
              serverTotal={serverTotal}
              serverGoods={serverGoods}
              onPaid={onPaid}
              onBack={() => {
                unlock();
                setPhase("details");
              }}
            />
          </Elements>
        )}
      </div>

      {/* Order summary */}
      <aside className="lg:sticky lg:top-28 h-fit border border-line p-6">
        <h2 className="font-display uppercase tracking-wide text-lg mb-5">Order</h2>
        <ul className="divide-y divide-line">
          {items.map((i) => (
            <li key={i.id} className="flex justify-between gap-3 py-3 text-sm">
              <span className="min-w-0">
                <span className="line-clamp-1">{i.name}</span>
                <span className="text-ash font-mono text-xs">× {i.qty}</span>
              </span>
              <span className="font-mono shrink-0">{aud.format(i.price * i.qty)}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-between font-mono text-sm py-3 mt-2 border-t border-line">
          <span className="text-ash">Subtotal (inc. GST)</span>
          <span>{aud.format(subtotal)}</span>
        </div>
        {promo && (
          <div className="flex justify-between gap-3 font-mono text-sm pb-3">
            <span className="text-ash">
              Promo {promo.code}
              {phase === "details" && (
                <button
                  type="button"
                  onClick={() => setPromo(null)}
                  className="ml-2 font-sans text-xs underline hover:text-accent-600"
                >
                  Remove
                </button>
              )}
              {!promoActive && (
                <span className="block font-sans text-[11px]">
                  Spend over {aud.format(promo.minSpendOver)} to use this code.
                </span>
              )}
            </span>
            <span>{promoActive ? `-${aud.format(discount)}` : aud.format(0)}</span>
          </div>
        )}
        {!promo && phase === "details" && (
          <div className="pb-3">
            <div className="flex gap-2">
              <input
                value={promoInput}
                onChange={(e) => setPromoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyPromo();
                  }
                }}
                aria-label="Promo code"
                placeholder="Promo code"
                autoCapitalize="characters"
                className={`${fieldClass} !py-2 text-sm uppercase placeholder:normal-case`}
              />
              <button
                type="button"
                onClick={applyPromo}
                disabled={promoChecking || !promoInput.trim()}
                className="btn btn-out !text-ink !py-2 text-sm shrink-0 disabled:opacity-60"
              >
                {promoChecking ? "…" : "Apply"}
              </button>
            </div>
            {promoError && <p className="mt-2 text-xs text-accent-600">{promoError}</p>}
          </div>
        )}
        <div className="flex justify-between font-mono text-sm">
          <span className="text-ash">Freight</span>
          {freight ? (
            <span className="text-right">
              {aud.format(freight.price)}
              {freight.service && (
                <span className="block text-[11px] text-ash font-sans">
                  {[freight.carrier, freight.service].filter(Boolean).join(" ")}
                </span>
              )}
            </span>
          ) : !quoted ? (
            <span className="text-right text-xs text-ash max-w-[60%]">
              Enter your delivery address
            </span>
          ) : (
            <span className="text-right text-xs text-ash max-w-[60%]">
              {freightRequired ? "Confirmed on quote" : "Calculated on quote"}
            </span>
          )}
        </div>
        <div className="flex justify-between font-mono text-base py-3 mt-2 border-t border-line font-semibold">
          <span>Total</span>
          {/* serverTotal is authoritative once the intent exists. Before that,
              show the quoted freight added on, so the number the customer agrees
              to is the number on screen. */}
          <span>{aud.format(serverFinance?.orderTotal ?? serverTotal ?? shownTotal)}</span>
        </div>
        {(serverFinance ?? (financing ? financeOffer : null)) && (
          <div className="font-mono text-sm space-y-1">
            <div className="flex justify-between">
              <span className="text-ash">Deposit today (20%)</span>
              <span>{aud.format((serverFinance ?? financeOffer)!.deposit)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-ash">GRENKE finance</span>
              <span>{aud.format((serverFinance ?? financeOffer)!.balance)}</span>
            </div>
            <p className="font-sans text-xs text-ash pt-1">
              From {aud.format((serverFinance ?? financeOffer)!.weekly)}/week ex GST over {FINANCE_TERM_MONTHS} months,
              subject to GRENKE approval.
            </p>
          </div>
        )}
        {!financing && !serverFinance && financeOffer && phase === "details" && (
          <button
            type="button"
            onClick={() => {
              setPayWith("grenke");
              document.getElementById("pay-with")?.scrollIntoView({ behavior: "smooth" });
            }}
            className="mt-2 w-full text-left border border-accent/40 bg-accent/5 px-3 py-2 text-sm text-ink hover:border-accent"
          >
            Or lease it through GRENKE from <span className="font-semibold">{aud.format(financeOffer.weekly)}/week</span> ex
            GST with a 20% deposit <span className="text-accent-600">→</span>
          </button>
        )}
      </aside>
    </div>
  );
}

function PayForm({
  billing,
  orderRefs,
  checkoutId,
  finance,
  subtotal,
  serverTotal,
  serverGoods,
  onPaid,
  onBack,
}: {
  billing: Billing;
  orderRefs: OrderRef[];
  checkoutId: string;
  finance: FinanceSplit | null;
  subtotal: number;
  serverTotal: number | null;
  serverGoods: number | null;
  onPaid?: (orderNumber: string, buyer: PaidBuyer, finance: FinanceSplit | null) => void;
  onBack: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const { clear } = useCart();
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ number: string } | null>(null);

  // What Stripe will actually charge (server-repriced). Falls back to the cart
  // subtotal only if the server didn't return an amount.
  const charge = serverTotal ?? subtotal;
  // Cart price drifted from live pricing - tell the customer before they pay.
  //
  // Compare GOODS against GOODS. `serverTotal` includes freight, so measuring it
  // against the cart subtotal made every freight-bearing order announce
  // "pricing updated since you added to cart" when nothing had repriced: the
  // difference was the delivery charge, itemised directly above. Alarming, and
  // it would have trained customers to distrust a message that matters.
  const priceChanged = serverGoods !== null && Math.abs(serverGoods - subtotal) >= 0.01;

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setPaying(true);
    setError(null);
    const { error: submitError } = await elements.submit();
    if (submitError) {
      setError(submitError.message ?? "Check your card details.");
      setPaying(false);
      return;
    }
    // For the return page's review offer, if Afterpay or Zip takes the customer
    // away. Cards never leave, so for them this is simply never read.
    rememberBuyer({ email: billing.email, state: billing.state });
    const { error: payError, paymentIntent } = await stripe.confirmPayment({
      elements,
      // Cards and wallets finish here. Afterpay and Zip send the customer to
      // their own site and back to return_url, where /checkout/complete places
      // the order from the intent (and the Stripe webhook does, if they never
      // come back).
      redirect: "if_required",
      confirmParams: {
        return_url: `${window.location.origin}/checkout/complete`,
        payment_method_data: {
          billing_details: {
            name: `${billing.first_name} ${billing.last_name}`.trim(),
            email: billing.email,
            phone: billing.phone,
            address: {
              line1: billing.address_1,
              // Required as a key once the Payment Element stops asking for the
              // address (fields below); the form has no second line.
              line2: "",
              city: billing.city,
              state: billing.state,
              postal_code: billing.postcode,
              country: "AU",
            },
          },
        },
      },
    });
    if (payError) {
      setError(payError.message ?? "Payment failed.");
      setPaying(false);
      return;
    }
    // Payment succeeded — create the WooCommerce order.
    try {
      const res = await fetch("/api/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: orderRefs,
          billing,
          shipping: billing,
          paymentIntentId: paymentIntent?.id,
          checkoutId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Order could not be recorded.");
      trackPurchase({ id: String(data.orderNumber), value: finance?.orderTotal ?? charge, email: billing.email });
      // Hand the confirmation up to the page BEFORE clearing the cart: clearing
      // flips the page's canPay gate and unmounts this component, so the page
      // must own the "order confirmed" screen for it to survive.
      onPaid?.(String(data.orderNumber), { email: billing.email, state: billing.state }, finance);
      forgetCheckoutId();
      clear();
      setDone({ number: data.orderNumber });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order failed after payment, we'll follow up.");
    } finally {
      setPaying(false);
    }
  }

  if (done) {
    return (
      <div className="border border-accent bg-accent/5 p-10 text-center">
        <p className="font-display uppercase tracking-wide text-2xl">Order confirmed</p>
        <p className="mt-3 text-ash">
          Thanks, your order <strong>#{done.number}</strong>{" "}is in. You&apos;ll get a confirmation email shortly.
        </p>

        <Link href="/all-equipment" className="btn btn-accent mt-8">
          Keep Shopping
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={pay} className="space-y-6">
      <h2 className="font-display uppercase tracking-wide text-lg">Payment</h2>
      {priceChanged && (
        <p className="text-sm border border-line bg-smoke px-4 py-3">
          Pricing updated since you added to cart. The current total is{" "}
          <strong>{aud.format(charge)}</strong> (was {aud.format(subtotal)}). You will be
          charged the current total.
        </p>
      )}
      {/* The details form above already took all of these, and pay() passes
          them on. Without this, Afterpay, Zip and Klarna ask for the email and
          name a second time. */}
      <PaymentElement
        options={{
          fields: { billingDetails: { name: "never", email: "never", phone: "never", address: "never" } },
        }}
      />
      {error && <p className="text-accent-600 text-sm">{error}</p>}
      <div className="flex flex-wrap gap-4">
        <button type="submit" disabled={!stripe || paying} className="btn btn-accent disabled:opacity-60">
          {paying ? "Processing…" : finance ? `Pay deposit ${aud.format(charge)}` : `Pay ${aud.format(charge)}`}
        </button>
        <button type="button" onClick={onBack} className="btn btn-out !text-ink">
          ← Back
        </button>
      </div>
      <p className="text-xs text-ash">Secured by Stripe. Your card details never touch our servers.</p>
    </form>
  );
}
