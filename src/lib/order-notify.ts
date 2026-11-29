// What happens after a card order exists: the customer's confirmation email,
// the team's "new web order" email, the buyer as a HubSpot contact, and the
// order as a closed-won HubSpot deal carrying what they paid.
//
// Until 2026-09-28 none of this existed. The checkout told the customer "you'll
// get a confirmation email shortly" and nothing sent one, and a paying customer
// never reached HubSpot, while a quote request did. Found by a test order on
// production that took real money and left no trace outside Stripe and the ERP.
//
// NONE OF THIS MAY FAIL AN ORDER. By the time it runs the card is charged and
// the order is written, so every step is caught, logged and reported as a
// result, never thrown. A slow Resend or HubSpot is cut off by a timeout rather
// than holding a paid customer's confirmation screen.
import type { OrderAddress, OrderLine } from "@/lib/order-lines";
import { internalRecipients, primaryRecipient } from "@/lib/notify-recipients";
import { createHubspotOrderDeal, submitHubspotForm } from "@/lib/hubspot";
import { financeComment, type FinanceSplit } from "@/lib/grenke-finance";

export type PlacedOrderNotice = {
  orderNumber: string;
  billing: OrderAddress;
  shipping?: OrderAddress;
  lines: OrderLine[];
  freight: { amount: number; service?: string; carrier?: string };
  chargedTotal: number;
  customerNote?: string;
  /** A promo code's discount, inc GST. */
  discount?: { code: string; amount: number };
  /** Set when the card paid a GRENKE deposit: chargedTotal is still the whole order. */
  finance?: FinanceSplit;
};

type StepResult = "sent" | "skipped" | "error";

const TIMEOUT_MS = 8000;
const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

export async function notifyOrderPlaced(order: PlacedOrderNotice): Promise<{
  customerEmail: StepResult;
  teamEmail: StepResult;
  hubspot: StepResult;
  hubspotDeal: StepResult;
}> {
  const [customerEmail, teamEmail, hubspot, hubspotDeal] = await Promise.all([
    guard("customer email", () => sendCustomerEmail(order)),
    guard("team email", () => sendTeamEmail(order)),
    guard("hubspot", () => submitOrderToHubspot(order)),
    guard("hubspot deal", () => submitOrderDeal(order)),
  ]);
  return { customerEmail, teamEmail, hubspot, hubspotDeal };
}

async function guard(step: string, fn: () => Promise<"sent" | "skipped">): Promise<StepResult> {
  try {
    return await fn();
  } catch (e) {
    console.error(`[order-notify] ${step} failed`, e);
    return "error";
  }
}

// ---------------------------------------------------------------------------

async function sendCustomerEmail(o: PlacedOrderNotice): Promise<"sent" | "skipped"> {
  const to = o.billing.email;
  if (!to) return "skipped";
  const name = o.billing.first_name?.trim();
  const html = `
    <p>${name ? `Hi ${escape(name)},` : "Hi,"}</p>
    ${
      o.finance
        ? `<p>Thanks for your order with MasterKraft. We've received your deposit of
    <strong>${aud.format(o.finance.deposit)}</strong> for order <strong>#${escape(o.orderNumber)}</strong>.</p>
    <p>You chose GRENKE lease finance for the balance of <strong>${aud.format(o.finance.balance)}</strong>
    (inc. GST). Our team will call you within one business day to complete the GRENKE application,
    which takes about 10 minutes over the phone and is signed electronically. Your order is prepared
    for dispatch once GRENKE approves it. Estimated repayments are ${aud.format(o.finance.weekly)}/week
    ex GST over ${o.finance.termMonths} months, subject to GRENKE's approval.</p>`
        : `<p>Thanks for your order with MasterKraft. We've received your payment and your order
    <strong>#${escape(o.orderNumber)}</strong> is being prepared.</p>`
    }
    ${orderTable(o)}
    ${addressBlock("Delivering to", o.shipping?.address_1 ? o.shipping : o.billing)}
    <p>We'll be in touch when it ships. If anything looks wrong, just reply to this email.</p>
    <p>MasterKraft</p>
  `;
  return resend({
    to: [to],
    reply_to: primaryRecipient(),
    subject: `Your MasterKraft order #${o.orderNumber}`,
    html,
  });
}

async function sendTeamEmail(o: PlacedOrderNotice): Promise<"sent" | "skipped"> {
  const b = o.billing;
  const html = `
    <h2>New web order #${escape(o.orderNumber)}</h2>
    <p><strong>${escape(fullName(b))}</strong>${b.company ? ` (${escape(b.company)})` : ""}<br/>
    ${escape(b.email ?? "")}${b.phone ? ` · ${escape(b.phone)}` : ""}</p>
    ${o.customerNote ? `<p><em>${escape(o.customerNote)}</em></p>` : ""}
    ${orderTable(o)}
    ${addressBlock("Ship to", o.shipping?.address_1 ? o.shipping : b)}
    ${
      o.finance
        ? `<p style="background:#fff4e5;padding:10px;border-left:4px solid #c73e37"><strong>Finance order.</strong> ${escape(financeComment(o.finance))} Call the buyer to start the GRENKE application. <strong>Not ready to ship</strong> until GRENKE funds the lease. The sales order is in Unleashed as Paid (Parked / Paid) for the deposit.</p>`
        : `<p>Paid in full by card through Stripe. The sales order is in Unleashed as <strong>Paid</strong> (Parked / Paid). <strong>Ready to ship.</strong></p>`
    }
  `;
  return resend({
    to: internalRecipients(),
    reply_to: b.email,
    subject: o.finance
      ? `GRENKE finance order #${o.orderNumber}: ${fullName(b) || b.email} (${aud.format(o.chargedTotal)}, deposit ${aud.format(o.finance.deposit)} paid)`
      : `Web order #${o.orderNumber}: ${fullName(b) || b.email} (${aud.format(o.chargedTotal)})`,
    html,
  });
}

// HubSpot's "Website Order (API)" form, built for this on 2026-09-28. It holds
// exactly these five fields, so company rides in the message rather than as a
// field the form does not define. NOT the quote form as a fallback: in HubSpot
// that is a club fit-out form with no email field, so it cannot make a contact.
async function submitOrderToHubspot(o: PlacedOrderNotice): Promise<"sent" | "skipped"> {
  const b = o.billing;
  const items = o.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ");
  const r = await submitHubspotForm(
    process.env.HUBSPOT_FORM_ORDER,
    [
      { name: "firstname", value: b.first_name ?? "" },
      { name: "lastname", value: b.last_name ?? "" },
      { name: "email", value: b.email ?? "" },
      { name: "phone", value: b.phone ?? "" },
      {
        name: "message",
        value:
          (o.finance
            ? `Web order #${o.orderNumber} (${aud.format(o.chargedTotal)}, GRENKE finance: deposit ${aud.format(o.finance.deposit)} paid, balance ${aud.format(o.finance.balance)} to finance): ${items}.`
            : `Web order #${o.orderNumber} (paid ${aud.format(o.chargedTotal)}): ${items}.`) +
          (b.company ? ` Company: ${b.company}.` : ""),
      },
    ],
    { pageName: "Web Order" },
  );
  return r === "submitted" ? "sent" : "skipped";
}

// The same order as a deal, so HubSpot's campaign reports can total revenue and
// not just count buyers. See createHubspotOrderDeal.
async function submitOrderDeal(o: PlacedOrderNotice): Promise<"sent" | "skipped"> {
  const b = o.billing;
  const r = await createHubspotOrderDeal({
    orderNumber: o.orderNumber,
    email: b.email ?? "",
    firstName: b.first_name?.trim(),
    lastName: b.last_name?.trim(),
    amount: o.chargedTotal,
    description:
      o.lines.map((l) => `${l.quantity}× ${l.name}${l.sku ? ` (${l.sku})` : ""}`).join("\n") +
      (o.freight.amount > 0 ? `\nFreight ${aud.format(o.freight.amount)}` : "") +
      (o.discount ? `\nPromo ${o.discount.code} -${aud.format(o.discount.amount)}` : "") +
      (b.company ? `\nCompany: ${b.company}` : "") +
      (o.finance ? `\n${financeComment(o.finance)}` : ""),
  });
  return r === "submitted" ? "sent" : "skipped";
}

// ---------------------------------------------------------------------------

async function resend(msg: {
  to: string[];
  reply_to?: string;
  subject: string;
  html: string;
}): Promise<"sent" | "skipped"> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.QUOTE_FROM_EMAIL;
  if (!apiKey || !from || msg.to.length === 0) return "skipped";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, ...msg }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
  return "sent";
}

function orderTable(o: PlacedOrderNotice): string {
  const cell = "padding:6px 12px 6px 0";
  const rows = o.lines
    .map(
      (l) =>
        `<tr><td style="${cell}">${escape(l.name)}${l.sku ? `<br><span style="color:#777;font:12px monospace">${escape(l.sku)}</span>` : ""}</td><td style="${cell};text-align:center">${l.quantity}</td><td style="padding:6px 0;text-align:right">${aud.format(l.unitPrice * l.quantity)}</td></tr>`
    )
    .join("");
  const freightLabel = [o.freight.carrier, o.freight.service].filter(Boolean).join(" ") || "Freight";
  const freightRow =
    o.freight.amount > 0
      ? `<tr><td style="${cell}">${escape(freightLabel)}</td><td></td><td style="padding:6px 0;text-align:right">${aud.format(o.freight.amount)}</td></tr>`
      : "";
  const discountRow = o.discount
    ? `<tr><td style="${cell}">Promo code ${escape(o.discount.code)}</td><td></td><td style="padding:6px 0;text-align:right">-${aud.format(o.discount.amount)}</td></tr>`
    : "";
  return `
    <table style="border-collapse:collapse;margin-top:12px"><tbody>${rows}${discountRow}${freightRow}
    ${
      o.finance
        ? `<tr><td style="${cell}"><strong>Order total (inc. GST)</strong></td><td></td><td style="padding:6px 0;text-align:right"><strong>${aud.format(o.chargedTotal)}</strong></td></tr>
    <tr><td style="${cell}">Deposit paid by card</td><td></td><td style="padding:6px 0;text-align:right">${aud.format(o.finance.deposit)}</td></tr>
    <tr><td style="${cell}">Balance via GRENKE finance</td><td></td><td style="padding:6px 0;text-align:right">${aud.format(o.finance.balance)}</td></tr>`
        : `<tr><td style="${cell}"><strong>Total paid (inc. GST)</strong></td><td></td><td style="padding:6px 0;text-align:right"><strong>${aud.format(o.chargedTotal)}</strong></td></tr>`
    }
    </tbody></table>`;
}

function addressBlock(label: string, a: OrderAddress): string {
  const parts = [
    fullName(a),
    a.company,
    a.address_1,
    [a.city, a.state, a.postcode].filter(Boolean).join(" "),
  ].filter((p): p is string => Boolean(p && p.trim()));
  if (parts.length === 0) return "";
  return `<p><strong>${label}</strong><br/>${parts.map(escape).join("<br/>")}</p>`;
}

function fullName(a: OrderAddress): string {
  return [a.first_name, a.last_name].filter(Boolean).join(" ").trim();
}

function escape(s: string) {
  return s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] || c);
}
