// Email the website buyer their tax invoice, once the site has raised it.
//
// WHY, 2026-11-30. complete-on-ship.ts raises the invoice in Unleashed when a
// web order ships, and Unleashed exports it to Xero, but nothing sent it to the
// customer: SO-00000943 shipped, INV-00000943 was raised and reached Xero, and
// Laura Nguyen had only the order receipt (no ABN, no GST amount, not a tax
// invoice) and the "on its way" email. Neither Unleashed nor Xero emails an
// invoice unless someone presses Send.
//
// BUILT FROM UNLEASHED'S INVOICE, not the cart: the numbers the customer sees
// are the numbers in Unleashed and Xero, so accounts reconcile one document.
// Lines are shown inc GST (what a consumer paid), with the GST and the ex-GST
// subtotal from Unleashed's own totals, which is what an Australian tax invoice
// needs: "Tax invoice", the seller's name and ABN, the date, what was supplied,
// the GST and the price. The buyer's name and address cover sales of $1,000+.
//
// ONLY INVOICES THE SITE RAISED (outcome "invoiced"). One raised by hand
// ("already_invoiced") is the office's: they may have sent it from Xero.
//
// ONCE, CLAIMED FIRST. A row is claimed before the send and released if the
// send fails, so overlapping runs cannot both email; a failure retries next
// hour, up to MAX_EMAIL_ATTEMPTS, then accounts are told to send it by hand.
//
// OFF UNTIL INVOICE_EMAILS_FROM IS SET. A date: only invoices the site raised on
// or after it are emailed, so switching on does not reach back further than
// intended.
import { primaryRecipient } from "@/lib/notify-recipients";
import type { InvoiceAddress, OrderInvoice } from "@/lib/unleashed";

export const MAX_EMAIL_ATTEMPTS = 3;
/** A claim older than this was a run that died mid-send; it can be taken again. */
const CLAIM_STALE_MS = 30 * 60_000;

export const SELLER = {
  name: "MasterKraft Pty Ltd",
  abn: "84 659 220 274",
  address: "8/337-339 Settlement Rd, Thomastown VIC 3074",
  phone: "(03) 9044 9575",
};

/** The date from INVOICE_EMAILS_FROM, or null when the feature is off. */
export function invoiceEmailsFrom(raw = process.env.INVOICE_EMAILS_FROM): Date | null {
  const v = raw?.trim();
  if (!v || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const money = (n: number) => aud.format(Math.round(n * 100) / 100);

function escape(s: string) {
  return s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] || c);
}

function longDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Melbourne" });
}

function addressLines(a: InvoiceAddress | null | undefined, fallbackName: string | null): string[] {
  const place = [a?.suburb, a?.region, a?.postcode].filter(Boolean).join(" ");
  return [a?.name ?? fallbackName, a?.street, a?.street2, place].filter((x): x is string => !!x && !!x.trim());
}

export type InvoiceEmailInput = {
  invoice: OrderInvoice;
  orderNumber: string;
  buyerName: string | null;
};

/** The customer's tax invoice email. Pure, so the content is tested rather than read. */
export function taxInvoiceEmail(x: InvoiceEmailInput): { subject: string; html: string } {
  const inv = x.invoice;
  const lines = inv.lines ?? [];
  const total = inv.total ?? lines.reduce((t, l) => t + l.lineTotal + l.lineTax, 0);
  const gst = inv.taxTotal ?? lines.reduce((t, l) => t + l.lineTax, 0);
  const subTotal = inv.subTotal ?? total - gst;
  const first = x.buyerName?.trim().split(/\s+/)[0];
  const cell = "padding:6px 12px 6px 0;border-bottom:1px solid #eee";
  const right = `${cell};text-align:right;white-space:nowrap`;
  const billTo = addressLines(inv.billTo, x.buyerName);

  const rows = lines
    .map(
      (l) => `<tr><td style="${cell}">${escape(l.description ?? l.code ?? "Item")}${
        l.code ? `<br><span style="color:#777;font:12px monospace">${escape(l.code)}</span>` : ""
      }</td><td style="${cell};text-align:center">${l.qty}</td><td style="${right}">${money(l.lineTotal + l.lineTax)}</td></tr>`
    )
    .join("");

  const html = `
    <p>${first ? `Hi ${escape(first)},` : "Hi,"}</p>
    <p>Your order <strong>#${escape(x.orderNumber)}</strong> has shipped. Here is your tax invoice for your records. It's paid in full, so there's nothing to pay.</p>
    <div style="border:1px solid #ddd;padding:16px 20px;margin:16px 0;max-width:560px">
      <h2 style="margin:0 0 4px;font-size:20px">Tax invoice</h2>
      <p style="margin:0 0 12px;color:#555">${escape(SELLER.name)} · ABN ${SELLER.abn}<br>${escape(SELLER.address)} · ${SELLER.phone}</p>
      <table style="border-collapse:collapse;margin-bottom:12px"><tbody>
        <tr><td style="padding:2px 16px 2px 0;color:#555">Invoice number</td><td><strong>${escape(inv.invoiceNumber)}</strong></td></tr>
        ${longDate(inv.invoiceDate) ? `<tr><td style="padding:2px 16px 2px 0;color:#555">Invoice date</td><td>${longDate(inv.invoiceDate)}</td></tr>` : ""}
        <tr><td style="padding:2px 16px 2px 0;color:#555">Order number</td><td>${escape(x.orderNumber)}</td></tr>
      </tbody></table>
      ${billTo.length ? `<p style="margin:0 0 12px"><strong>Bill to</strong><br>${billTo.map(escape).join("<br>")}</p>` : ""}
      <table style="border-collapse:collapse;width:100%"><thead><tr>
        <th style="${cell};text-align:left">Description</th><th style="${cell};text-align:center">Qty</th><th style="${cell};text-align:right">Amount (inc. GST)</th>
      </tr></thead><tbody>${rows}
        <tr><td colspan="2" style="padding:6px 12px 2px 0;text-align:right">Subtotal (ex. GST)</td><td style="padding:6px 0 2px;text-align:right">${money(subTotal)}</td></tr>
        <tr><td colspan="2" style="padding:2px 12px 2px 0;text-align:right">GST</td><td style="padding:2px 0;text-align:right">${money(gst)}</td></tr>
        <tr><td colspan="2" style="padding:2px 12px 2px 0;text-align:right"><strong>Total (inc. GST)</strong></td><td style="padding:2px 0;text-align:right"><strong>${money(total)}</strong></td></tr>
        <tr><td colspan="2" style="padding:2px 12px 2px 0;text-align:right">Paid by card</td><td style="padding:2px 0;text-align:right">${money(total)}</td></tr>
        <tr><td colspan="2" style="padding:2px 12px 2px 0;text-align:right"><strong>Amount due</strong></td><td style="padding:2px 0;text-align:right"><strong>${money(0)}</strong></td></tr>
      </tbody></table>
    </div>
    <p>If anything on it needs changing, such as a business name or ABN for your records, just reply to this email.</p>
    <p>MasterKraft</p>
  `;
  return { subject: `Tax invoice ${inv.invoiceNumber} for your MasterKraft order #${x.orderNumber}`, html };
}

export type EmailRow = {
  order_number: string;
  invoice_number: string | null;
  customer_email_attempts: number;
};

export type EmailDeps = {
  /** Invoiced rows not yet emailed, raised on or after `from`, with attempts left. */
  pending: (from: Date) => Promise<EmailRow[]>;
  /** Take the row for this run. False when another run holds it or it has been sent. */
  claim: (orderNumber: string, staleBefore: Date) => Promise<boolean>;
  markSent: (orderNumber: string, email: string) => Promise<void>;
  markFailed: (orderNumber: string, attempts: number, error: string) => Promise<void>;
  getOrder: (orderNumber: string) => Promise<{ buyer: { name: string | null; email: string | null } } | null>;
  getInvoices: (orderNumber: string) => Promise<OrderInvoice[]>;
  send: (msg: { to: string[]; reply_to?: string; subject: string; html: string }) => Promise<void>;
};

export type EmailResult = {
  sent: { order: string; invoice: string; to: string }[];
  /** Told once on the first failure and once when retries run out. */
  problems: { order: string; error: string; final: boolean }[];
};

/** Email each newly raised invoice to its buyer. Never throws for one order's failure. */
export async function emailInvoices(from: Date, deps: EmailDeps, now = new Date()): Promise<EmailResult> {
  const result: EmailResult = { sent: [], problems: [] };
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);
  for (const row of await deps.pending(from)) {
    if (row.customer_email_attempts >= MAX_EMAIL_ATTEMPTS) continue;
    if (!(await deps.claim(row.order_number, staleBefore))) continue;
    const attempts = row.customer_email_attempts + 1;
    try {
      const order = await deps.getOrder(row.order_number);
      const to = order?.buyer.email;
      if (!to) throw new Error("no buyer email on the sales order");
      const invoices = await deps.getInvoices(row.order_number);
      const invoice =
        invoices.find((i) => i.status === "Completed" && i.invoiceNumber === row.invoice_number) ??
        invoices.find((i) => i.status === "Completed");
      if (!invoice) throw new Error("no Completed invoice on the order in Unleashed");
      const { subject, html } = taxInvoiceEmail({
        invoice,
        orderNumber: row.order_number,
        buyerName: order.buyer.name,
      });
      await deps.send({ to: [to], reply_to: primaryRecipient(), subject, html });
      await deps.markSent(row.order_number, to);
      result.sent.push({ order: row.order_number, invoice: invoice.invoiceNumber, to });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await deps
        .markFailed(row.order_number, attempts, error.slice(0, 500))
        .catch((err) => console.error("[invoice-email] could not record failure", row.order_number, err));
      const final = attempts >= MAX_EMAIL_ATTEMPTS;
      if (attempts === 1 || final) result.problems.push({ order: row.order_number, error, final });
    }
  }
  return result;
}
