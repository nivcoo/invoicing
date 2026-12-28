import type Stripe from "stripe";
import { fiscalPosition, type Invoicing, type FiscalAccount } from "../config.js";
import { documentFormat } from "../format.js";
import { creditReason } from "../locales/services.js";
import { existingDocument, issueCredit, issueInvoice } from "../ledger.js";
import type { FiscalAmounts } from "../model.js";
import { invoiceAmounts, stripeId, subscriptionAmounts, verifyReverseCharge } from "./amounts.js";
import { verifyStripeProvider } from "./reconcile.js";

export { invoiceAmounts, stripeId, verifyReverseCharge };
export { reconcileFiscalPage, type FiscalCandidate } from "./reconcile.js";

export interface StripeInvoicing extends Invoicing {
  provider: "stripe";
  euConsumerVat?: { ossFrom: number | null };
  acceptsPrices(ids: string[], currency: string): Promise<boolean>;
}

export interface StripeFiscalAccount extends FiscalAccount {
  stripe_customer: string;
}

export interface FiscalStripeEvent {
  id: string;
  kind: Stripe.Event.Type;
  object_id: string;
}

export interface FiscalRefundRisk {
  charge: string | null;
  paymentIntent: string | null;
  currency: string;
  amount: number;
  invoices: { id: string; subscription: string | null }[];
}

export const creditEvents: readonly Stripe.Event.Type[] = [
  "credit_note.created", "credit_note.updated", "credit_note.voided",
];

async function invoiceFor(stripe: Stripe, account: StripeFiscalAccount, id: string) {
  const invoice = await stripe.invoices.retrieve(id);
  if (invoice.id !== id || stripeId(invoice.customer) !== account.stripe_customer ||
      !invoice.parent?.subscription_details?.subscription)
    throw new Error("Unmatched Stripe subscription invoice");
  return invoice;
}

export async function fiscalInvoice(config: StripeInvoicing, stripe: Stripe, account: StripeFiscalAccount,
  event: string, invoice: Stripe.Invoice) {
  verifyStripeProvider(config);
  if (stripeId(invoice.customer) !== account.stripe_customer ||
      (invoice.account_country != null && invoice.account_country !== config.seller.country) ||
      invoice.livemode !== !config.test ||
      !invoice.parent?.subscription_details?.subscription)
    throw new Error("Fiscal invoice origin mismatch");
  const prior = await existingDocument(config, account, invoice.id, invoice.id);
  if (prior && (prior.gross !== invoice.total || prior.currency !== invoice.currency ||
      prior.net !== invoice.total_excluding_tax))
    throw new Error("Finalized Stripe invoice changed");
  if (invoice.status === "void" || invoice.status === "uncollectible") {
    if (prior) await settle(config, prior.number, invoice.status);
    return null;
  }
  if (!prior && invoice.status === "open" && invoice.billing_reason !== "subscription_cycle") return null;
  if (!prior && invoice.total === 0 && !invoice.amount_paid && !invoice.amount_due && !invoice.total_excluding_tax)
    return null;
  let amounts: FiscalAmounts | null = prior;
  if (!amounts) {
    const prices = new Set<string>();
    for (const item of invoice.lines.data) {
      const price = stripeId(item.pricing?.price_details?.price);
      if (!price) throw new Error("Missing fiscal subscription price");
      prices.add(price);
    }
    if (!prices.size || !await config.acceptsPrices([...prices], invoice.currency))
      throw new Error("Unmatched fiscal subscription price");
    amounts = await subscriptionAmounts(stripe, invoice, config.seller.country,
      documentFormat(config.seller.country, config.format).language, config.euConsumerVat);
    if (!amounts) return null;
    await verifyReverseCharge(stripe, invoice, amounts);
  }
  const doc = await issueInvoice(config, account, event, invoice.id, amounts);
  if (invoice.status === "paid") await settle(config, doc.number, "paid");
  return doc;
}

async function settle(config: Invoicing, number: string, status: string) {
  await config.db.prepare(
    `INSERT INTO fiscal_settlements(number,status) VALUES(?,?)
     ON CONFLICT(number) DO UPDATE SET status=excluded.status
     WHERE fiscal_settlements.status='uncollectible' AND excluded.status<>'uncollectible'`,
  ).bind(fiscalPosition(config, number), status).run();
}

async function adjustRefund(config: StripeInvoicing, stripe: Stripe, account: StripeFiscalAccount, event: string,
  invoice: Stripe.Invoice, refund: Stripe.Refund, expectedVat?: number) {
  if (refund.status !== "succeeded") {
    if (await existingDocument(config, account, refund.id, invoice.id))
      throw new Error("Credited refund no longer successful");
    return;
  }
  if (refund.currency !== invoice.currency || refund.amount > invoice.amount_paid ||
      (refund.customer && stripeId(refund.customer) !== account.stripe_customer) || invoice.status !== "paid")
    throw new Error("Refund identity mismatch");
  const doc = await fiscalInvoice(config, stripe, account, event, invoice);
  if (!doc) throw new Error("Missing refunded invoice");
  await issueCredit(config, account, event, invoice.id, doc, {
    source: refund.id, amount: refund.amount, taxPoint: refund.created, vat: expectedVat,
    reason: creditReason(documentFormat(doc.seller.country, doc.format).language, true),
  });
}

export async function refundDocuments(config: StripeInvoicing, stripe: Stripe, account: StripeFiscalAccount,
  entry: FiscalStripeEvent, risk: FiscalRefundRisk) {
  verifyStripeProvider(config);
  if (!risk.paymentIntent || !risk.charge || !risk.invoices.some((i) => i.subscription)) return;
  if (risk.invoices.length !== 1 || !risk.invoices[0].subscription)
    throw new Error("Ambiguous refund invoice");
  const invoice = await invoiceFor(stripe, account, risk.invoices[0].id);
  if (stripeId(invoice.parent?.subscription_details?.subscription) !== risk.invoices[0].subscription ||
      invoice.currency !== risk.currency)
    throw new Error("Refund invoice mismatch");
  const apply = async (refund: Stripe.Refund) => {
    if (stripeId(refund.charge) !== risk.charge || stripeId(refund.payment_intent) !== risk.paymentIntent)
      throw new Error("Refund payment mismatch");
    await adjustRefund(config, stripe, account, entry.id, invoice, refund);
  };
  if (entry.kind === "charge.refunded") {
    const refunds: Stripe.Refund[] = [];
    for await (const refund of stripe.refunds.list({ charge: risk.charge, limit: 100 })) refunds.push(refund);
    for (const refund of refunds.reverse()) await apply(refund);
  } else {
    const refund = await stripe.refunds.retrieve(entry.object_id);
    if (refund.id !== entry.object_id || refund.amount !== risk.amount) throw new Error("Refund object mismatch");
    await apply(refund);
  }
}

export async function stripeCredit(config: StripeInvoicing, stripe: Stripe, account: StripeFiscalAccount, entry: FiscalStripeEvent) {
  verifyStripeProvider(config);
  const note = await stripe.creditNotes.retrieve(entry.object_id);
  if (note.id !== entry.object_id || stripeId(note.customer) !== account.stripe_customer ||
      note.livemode !== !config.test || note.status !== "issued" ||
      note.total !== note.amount || note.total_excluding_tax === null || note.refunds.length > 1)
    throw new Error("Stripe credit note requires review");
  const invoice = await invoiceFor(stripe, account, stripeId(note.invoice)!);
  if (note.currency !== invoice.currency) throw new Error("Credit currency mismatch");
  const vat = note.total - note.total_excluding_tax;
  const linked = note.refunds[0];
  if (linked) {
    const id = stripeId(linked.refund);
    if (!id || linked.amount_refunded !== note.amount) throw new Error("Mixed refund credit");
    const refund = await stripe.refunds.retrieve(id);
    if (refund.id !== id || refund.amount !== note.amount || refund.status !== "succeeded")
      throw new Error("Unsettled credit refund");
    await adjustRefund(config, stripe, account, entry.id, invoice, refund, vat);
    return;
  }
  const original = await fiscalInvoice(config, stripe, account, entry.id, invoice);
  if (!original) throw new Error("Missing credited invoice");
  await issueCredit(config, account, entry.id, invoice.id, original, {
    source: note.id, amount: note.amount, taxPoint: note.effective_at ?? note.created, vat,
    reason: creditReason(documentFormat(original.seller.country, original.format).language, false),
  });
}
