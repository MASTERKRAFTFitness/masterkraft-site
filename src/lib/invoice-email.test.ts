import { describe, expect, it, vi } from "vitest";
import { MAX_EMAIL_ATTEMPTS, emailInvoices, invoiceEmailsFrom, taxInvoiceEmail, type EmailDeps } from "./invoice-email";
import { mapInvoice, type OrderInvoice } from "./unleashed";

// INV-00000943 as Unleashed returned it on 2026-11-30: the first invoice the
// site raised on its own. Amounts are ex GST, as Unleashed holds them.
const raw943 = {
  InvoiceNumber: "INV-00000943",
  OrderNumber: "SO-00000943",
  InvoiceStatus: "Completed",
  InvoiceDate: "/Date(1796011034765)/",
  SubTotal: 132.34,
  TaxTotal: 13.23,
  Total: 145.57,
  PostalAddress: {
    AddressName: "Laura Nguyen",
    StreetAddress: "2/7 Berkeley Cresent",
    StreetAddress2: "",
    Suburb: "Altona North",
    City: "Altona North",
    Region: "VIC",
    PostalCode: "3025",
  },
  InvoiceLines: [
    { Product: { ProductCode: "MMDBRH12", ProductDescription: "Rubber Hex Dumbbell - 10kg" }, InvoiceQuantity: 2, LineTotal: 64, LineTax: 6.4 },
    { Product: { ProductCode: "MMDBRH06", ProductDescription: "Rubber Hex Dumbbell - 5kg" }, InvoiceQuantity: 2, LineTotal: 32, LineTax: 3.2 },
    { Product: { ProductCode: "MKFR", ProductDescription: "Freight - Local" }, InvoiceQuantity: 1, LineTotal: 36.34, LineTax: 3.63 },
    { Product: null, Comments: "Stripe: pi_3WEB943", LineTotal: 0, LineTax: 0 },
  ],
};
const inv943 = mapInvoice(raw943);

describe("mapInvoice", () => {
  it("keeps what a tax invoice needs and drops comment lines", () => {
    expect(inv943.invoiceNumber).toBe("INV-00000943");
    expect(inv943.subTotal).toBe(132.34);
    expect(inv943.taxTotal).toBe(13.23);
    expect(inv943.lines).toHaveLength(3);
    expect(inv943.billTo?.postcode).toBe("3025");
    expect(inv943.invoiceDate?.slice(0, 10)).toBe("2026-11-30");
  });
});

describe("taxInvoiceEmail", () => {
  const { subject, html } = taxInvoiceEmail({
    invoice: inv943,
    orderNumber: "SO-00000943",
    buyerName: "Laura Nguyen",
  });

  it("is a tax invoice: seller, ABN, number, date, GST and total", () => {
    expect(subject).toBe("Tax invoice INV-00000943 for your MasterKraft order #SO-00000943");
    expect(html).toContain("Tax invoice");
    expect(html).toContain("MasterKraft Pty Ltd · ABN 84 659 220 274");
    expect(html).toContain("INV-00000943");
    expect(html).toContain("30 November 2026");
    expect(html).toContain("$132.34");
    expect(html).toContain("$13.23");
    expect(html).toContain("$145.57");
  });

  it("shows lines inc GST, matching what the customer paid", () => {
    expect(html).toContain("$70.40");
    expect(html).toContain("$35.20");
    expect(html).toContain("$39.97");
    expect(html).not.toContain("Stripe");
  });

  it("says it is paid, with the buyer's name and address", () => {
    expect(html).toContain("Hi Laura,");
    // No date: Unleashed's OrderDate moves when the order is rewritten (SO-00000943
    // showed 30 Nov for a 28 Nov payment), so it is not the payment date.
    expect(html).toContain("Paid by card");
    expect(html).not.toContain("Paid by card on");
    expect(html).toContain("Amount due");
    expect(html).toContain("2/7 Berkeley Cresent");
    expect(html).toContain("Altona North VIC 3025");
  });

  it("escapes what came from Unleashed", () => {
    const x = taxInvoiceEmail({
      invoice: { ...inv943, lines: [{ code: null, description: "<b>x</b>", qty: 1, lineTotal: 1, lineTax: 0.1 }] },
      orderNumber: "SO-1",
      buyerName: null,
    });
    expect(x.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(x.html).toContain("Hi,");
  });
});

describe("invoiceEmailsFrom", () => {
  it("is off without a real date", () => {
    expect(invoiceEmailsFrom(undefined)).toBeNull();
    expect(invoiceEmailsFrom("1")).toBeNull();
    expect(invoiceEmailsFrom("2026-11-30")?.toISOString().slice(0, 10)).toBe("2026-11-30");
  });
});

describe("emailInvoices", () => {
  const from = new Date("2026-11-30");
  const deps = (over: Partial<EmailDeps> = {}): EmailDeps => ({
    pending: vi.fn(async () => [{ order_number: "SO-00000943", invoice_number: "INV-00000943", customer_email_attempts: 0 }]),
    claim: vi.fn(async () => true),
    markSent: vi.fn(async () => {}),
    markFailed: vi.fn(async () => {}),
    getOrder: vi.fn(async () => ({ buyer: { name: "Laura Nguyen", email: "laura@example.com" } })),
    getInvoices: vi.fn(async (): Promise<OrderInvoice[]> => [inv943]),
    send: vi.fn(async () => {}),
    ...over,
  });

  it("emails the buyer and records it", async () => {
    const d = deps();
    const r = await emailInvoices(from, d);
    expect(d.send).toHaveBeenCalledWith(expect.objectContaining({ to: ["laura@example.com"] }));
    expect(d.markSent).toHaveBeenCalledWith("SO-00000943", "laura@example.com");
    expect(r.sent).toEqual([{ order: "SO-00000943", invoice: "INV-00000943", to: "laura@example.com" }]);
  });

  it("does nothing when another run holds the claim", async () => {
    const d = deps({ claim: vi.fn(async () => false) });
    const r = await emailInvoices(from, d);
    expect(d.send).not.toHaveBeenCalled();
    expect(r.sent).toEqual([]);
  });

  it("does not send without a buyer email, and says so once", async () => {
    const d = deps({ getOrder: vi.fn(async () => ({ buyer: { name: null, email: null } })) });
    const r = await emailInvoices(from, d);
    expect(d.send).not.toHaveBeenCalled();
    expect(d.markFailed).toHaveBeenCalledWith("SO-00000943", 1, "no buyer email on the sales order");
    expect(r.problems).toEqual([{ order: "SO-00000943", error: "no buyer email on the sales order", final: false }]);
  });

  it("never emails an invoice that is not Completed", async () => {
    const d = deps({ getInvoices: vi.fn(async () => [{ ...inv943, status: "Parked" }]) });
    await emailInvoices(from, d);
    expect(d.send).not.toHaveBeenCalled();
  });

  it("stays quiet on a middle retry and speaks when retries run out", async () => {
    const failing = { send: vi.fn(async () => { throw new Error("Resend 500"); }) };
    const mid = await emailInvoices(from, deps({ ...failing, pending: vi.fn(async () => [{ order_number: "SO-1", invoice_number: "INV-1", customer_email_attempts: 1 }]) }));
    expect(mid.problems).toEqual([]);
    const last = await emailInvoices(from, deps({ ...failing, pending: vi.fn(async () => [{ order_number: "SO-1", invoice_number: "INV-1", customer_email_attempts: MAX_EMAIL_ATTEMPTS - 1 }]) }));
    expect(last.problems).toEqual([{ order: "SO-1", error: "Resend 500", final: true }]);
  });

  it("skips a row that is out of attempts without claiming it", async () => {
    const d = deps({ pending: vi.fn(async () => [{ order_number: "SO-1", invoice_number: "INV-1", customer_email_attempts: MAX_EMAIL_ATTEMPTS }]) });
    await emailInvoices(from, d);
    expect(d.claim).not.toHaveBeenCalled();
  });
});
