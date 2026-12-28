import type Stripe from "stripe";
import { supportsCurrency, type DocumentLanguage, type FiscalAmounts, type FiscalLine, type FiscalParty } from "../model.js";
import { serviceDescription } from "../locales/services.js";
import { invoiceTotals, taxInCents } from "../pricing.js";
import { isEuCountry } from "../tax.js";
import type { StripeInvoicing } from "./index.js";

const standardRate = 20;

export function stripeId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id ?? null;
}

function customerSnapshot(invoice: Stripe.Invoice): FiscalParty {
  const name = invoice.customer_name?.trim();
  const address = invoice.customer_address;
  const country = address?.country?.trim().toUpperCase();
  if (!name || !address?.line1?.trim() || !address.city?.trim() || !country || !/^[A-Z]{2}$/.test(country))
    throw new Error("Missing fiscal customer details");
  const ids = invoice.customer_tax_ids ?? [];
  const vat = ids.filter((id) => id.type.endsWith("_vat"));
  if (vat.length > 1 || (vat.length && !vat[0].value?.trim()))
    throw new Error("Ambiguous customer VAT ID");
  return {
    name,
    address: [address.line1, address.line2, address.postal_code, address.city, address.state]
      .map((field) => field?.trim()).filter(Boolean).join(", "),
    country,
    vatId: vat[0]?.value?.trim() ?? null,
    registration: ids.find((id) => id.type !== "unknown" && !id.type.endsWith("_vat"))?.value?.trim() || null,
  };
}

export async function verifyReverseCharge(stripe: Stripe, invoice: Stripe.Invoice, amounts: FiscalAmounts) {
  if (amounts.taxReason !== "reverse_charge") return;
  const customer = stripeId(invoice.customer);
  if (!customer) throw new Error("Missing fiscal customer");
  for await (const id of stripe.customers.listTaxIds(customer, { limit: 100 })) {
    if (id.type === "eu_vat" && id.value === amounts.customer.vatId && id.livemode === invoice.livemode &&
        id.verification?.status === "verified") return;
  }
  throw new Error("Customer EU VAT ID not verified");
}

function metropolitanFrance(address: Stripe.Invoice["customer_address"]) {
  return address?.country === "FR" && /^(?:0[1-9]|[1-8]\d|9[0-5])\d{3}$/.test(address.postal_code?.trim() ?? "");
}

interface ConsumerTax {
  euConsumerVat: NonNullable<FiscalAmounts["euConsumerVat"]>;
  rate: number;
}

async function consumerTax(stripe: Stripe, invoice: Stripe.Invoice, country: string, taxPoint: number,
  policy: NonNullable<StripeInvoicing["euConsumerVat"]>): Promise<ConsumerTax> {
  const { ossFrom } = policy;
  const tax = invoice.total_taxes?.[0];
  const id = tax?.tax_rate_details?.tax_rate;
  if ((ossFrom !== null && (!Number.isSafeInteger(ossFrom) || ossFrom < 0)) ||
      !Array.isArray(invoice.customer_tax_ids) || invoice.customer_tax_ids.length ||
      ("customer_business_name" in invoice && invoice.customer_business_name) ||
      (invoice.customer_tax_exempt && invoice.customer_tax_exempt !== "none") ||
      [invoice.customer_shipping, invoice.shipping_details].some((shipping) =>
        shipping?.address && shipping.address.country !== country) ||
      invoice.total_taxes?.length !== 1 || tax?.taxability_reason !== "standard_rated" ||
      tax.tax_behavior !== "inclusive" || tax.taxable_amount !== invoice.total_excluding_tax ||
      typeof id !== "string" || !/^txr_[A-Za-z0-9_]+$/.test(id))
    throw new Error("EU consumer sale requires VAT review");
  if (ossFrom === null || taxPoint < ossFrom)
    return { euConsumerVat: { scheme: "small_seller", country: "BG" }, rate: standardRate };

  const detail = await stripe.taxRates.retrieve(id);
  const rate = detail.effective_percentage;
  if (detail.object !== "tax_rate" || detail.id !== id || detail.livemode !== invoice.livemode || detail.country !== country ||
      detail.tax_type !== "vat" || detail.rate_type !== "percentage" || !detail.inclusive ||
      rate === null || !Number.isFinite(rate) || rate <= 0 || rate > 100 ||
      Math.round(rate * 100) / 100 !== rate || detail.percentage !== rate)
    throw new Error("Invalid Stripe OSS VAT rate");
  return { euConsumerVat: { scheme: "oss", country }, rate };
}

function taxDetails(invoice: Stripe.Invoice, customer: FiscalParty, sellerCountry: string, consumer?: ConsumerTax) {
  const taxes = invoice.total_taxes;
  if (!taxes?.length || taxes.some((tax) => tax.tax_behavior !== "inclusive" || !Number.isSafeInteger(tax.amount)))
    throw new Error("Incomplete automatic tax breakdown");
  const { country, vatId } = customer;
  if (sellerCountry !== "BG" && sellerCountry !== "FR") throw new Error("Unsupported VAT jurisdiction");
  if (sellerCountry === "FR" && (
    (invoice.account_country && invoice.account_country !== "FR") || !metropolitanFrance(invoice.customer_address) ||
    [invoice.customer_shipping, invoice.shipping_details].some((shipping) =>
      shipping?.address && !metropolitanFrance(shipping.address)) ||
    (invoice.customer_tax_exempt && invoice.customer_tax_exempt !== "none") ||
    (vatId && (!/^FR[A-Z0-9]{2}\d{9}$/.test(vatId) || !invoice.customer_tax_ids?.some((id) => id.type === "eu_vat")))
  )) throw new Error("French sale requires VAT review");
  if (country === sellerCountry || consumer) {
    const tax = taxes[0];
    const rate = consumer?.rate ?? standardRate;
    if (taxes.length !== 1 || tax.taxability_reason !== "standard_rated" || !tax.tax_rate_details?.tax_rate ||
        tax.taxable_amount !== invoice.total_excluding_tax ||
        Math.abs(tax.amount - invoice.total * rate / (100 + rate)) > 0.5)
      throw new Error(consumer ? "Unexpected EU consumer VAT" :
        country === "FR" ? "Unexpected French VAT rate" : "Unexpected Bulgarian VAT rate");
    return { taxReason: "standard", rate, vat: tax.amount } as const;
  }
  if (taxes.some((tax) => tax.amount !== 0)) throw new Error("Unexpected foreign tax");
  if (isEuCountry(country)) {
    if (taxes.some((tax) => tax.taxability_reason !== "reverse_charge") ||
        !vatId?.startsWith(country === "GR" ? "EL" : country) ||
        !invoice.customer_tax_ids?.some((id) => id.type === "eu_vat" && id.value === vatId))
      throw new Error("EU sale requires VAT review");
    return { taxReason: "reverse_charge", rate: 0, vat: 0 } as const;
  }
  if (taxes.some((tax) => !["not_subject_to_tax", "not_collecting"].includes(tax.taxability_reason)))
    throw new Error("Unsupported international VAT treatment");
  return { taxReason: "outside_eu", rate: 0, vat: 0 } as const;
}

function invoiceLine(invoice: Stripe.Invoice, item: Stripe.InvoiceLineItem, rate: number, language: DocumentLanguage): FiscalLine {
  const quantity = Number(item.quantity_decimal ?? item.quantity ?? 1);
  const { start, end } = item.period;
  const service = item.description?.trim();
  const proration = (item.parent?.subscription_item_details ?? item.parent?.invoice_item_details)?.proration;
  const credits = item.pretax_credit_amounts?.length ? item.pretax_credit_amounts : item.discount_amounts ?? [];
  if (!item.id || !service || (item.invoice && item.invoice !== invoice.id) || item.currency !== invoice.currency ||
      ![quantity, start, end, item.amount].every(Number.isSafeInteger) || quantity <= 0 ||
      start <= 0 || end <= start || credits.some((credit) => !Number.isSafeInteger(credit.amount) || credit.amount < 0))
    throw new Error("Invalid fiscal invoice line");
  let gross = item.amount;
  let discount = 0;
  for (const credit of credits) {
    gross -= credit.amount;
    if (!("type" in credit) || credit.type === "discount") discount += credit.amount;
  }
  if (gross < 0 && (credits.length || !proration))
    throw new Error("Inconsistent line discount or proration");
  const taxes = item.taxes ?? [];
  if ((gross !== 0 && !taxes.length) || (rate && taxes.length > 1) ||
      taxes.some((tax) => !Number.isSafeInteger(tax.amount) || tax.tax_behavior !== "inclusive" ||
        (!rate && tax.amount !== 0) || !invoice.total_taxes?.some((total) =>
          total.tax_rate_details?.tax_rate === tax.tax_rate_details?.tax_rate &&
          total.taxability_reason === tax.taxability_reason)))
    throw new Error("Inconsistent line tax treatment");
  const vat = taxes.reduce((sum, tax) => sum + tax.amount, 0);
  const net = gross - vat;
  if (Math.abs(vat - gross * rate / (100 + rate)) >= 1 ||
      (rate && gross && taxes[0]?.taxable_amount !== net))
    throw new Error("Inconsistent line VAT");
  const description = serviceDescription(language, proration ? "proration" : "service", service);
  const line: FiscalLine = { description, kind: "services", quantity, start, end, net, vat, gross, rate };
  if (discount) {
    const before = gross + discount;
    line.discountNet = before - Number(taxInCents(BigInt(before), rate, true)) - net;
  }
  return line;
}

function invoiceInput(invoice: Stripe.Invoice, sellerCountry: string) {
  const { total: gross, total_excluding_tax: net, amount_paid: paid, amount_due: due, amount_remaining: remaining,
    starting_balance: opening, ending_balance: closing, status_transitions: transitions } = invoice;
  const payableAt = invoice.due_date ?? invoice.effective_at ?? transitions.finalized_at;
  if ((invoice.status !== "paid" && invoice.status !== "open") || !payableAt || payableAt < 0 || !Number.isSafeInteger(payableAt) ||
      (transitions.paid_at != null && (transitions.paid_at <= 0 || !Number.isSafeInteger(transitions.paid_at))) ||
      ![gross, opening, closing, paid, due, remaining].every(Number.isSafeInteger) || closing === null ||
      gross < 0 || paid < 0 || remaining < 0 || due !== paid + remaining || due !== gross + opening - closing ||
      (invoice.status === "paid" && remaining !== 0) || invoice.amount_overpaid || invoice.amount_paid_off_stripe ||
      invoice.pre_payment_credit_notes_amount || invoice.amount_shipping ||
      (invoice.post_payment_credit_notes_amount && (invoice.status !== "paid" ||
        !Number.isSafeInteger(invoice.post_payment_credit_notes_amount) ||
        invoice.post_payment_credit_notes_amount < 0 || invoice.post_payment_credit_notes_amount > gross)) ||
      invoice.from_invoice || invoice.latest_revision)
    throw new Error("Unsupported fiscal invoice settlement");
  if (gross === 0 && !net && !paid && !due) return null;
  if (!supportsCurrency(sellerCountry, invoice.currency) || gross === 0 || !invoice.automatic_tax?.enabled ||
      invoice.automatic_tax.status !== "complete" || invoice.automatic_tax.disabled_reason ||
      invoice.lines.has_more || !invoice.lines.data.length ||
      new Set(invoice.lines.data.map((item) => item.id)).size !== invoice.lines.data.length)
    throw new Error("Incomplete fiscal invoice");
  const customer = customerSnapshot(invoice);
  if (sellerCountry === "FR") {
    const registrations = (invoice.customer_tax_ids ?? []).filter((id) => !id.type.endsWith("_vat"));
    if (registrations.length > 1 || registrations.some((id) => id.type !== "fr_siret" || !/^\d{14}$/.test(id.value ?? "")))
      throw new Error("Ambiguous French company registration");
    if (registrations.length) customer.registration = registrations[0].value!.slice(0, 9);
  }
  const taxPoint = Math.min(payableAt, transitions.paid_at ?? payableAt);
  return { customer, taxPoint };
}

function calculate(invoice: Stripe.Invoice, sellerCountry: string, language: DocumentLanguage,
  { customer, taxPoint }: Pick<FiscalAmounts, "customer" | "taxPoint">, consumer?: ConsumerTax): FiscalAmounts {
  const { total: gross, total_excluding_tax: net } = invoice;
  const { rate, taxReason, vat } = taxDetails(invoice, customer, sellerCountry, consumer);
  const lines = invoice.lines.data.map((item) => invoiceLine(invoice, item, rate, language));
  const totals = invoiceTotals(lines);
  if (net !== totals.net || vat !== totals.vat || gross !== totals.gross || net < 0 || vat < 0)
    throw new Error("Inconsistent fiscal invoice totals");
  return { customer, currency: invoice.currency, taxPoint, taxReason, lines, net, vat, gross,
    ...(consumer ? { euConsumerVat: consumer.euConsumerVat } : {}) };
}

export function invoiceAmounts(
  invoice: Stripe.Invoice, sellerCountry = "BG", language: DocumentLanguage = sellerCountry === "FR" ? "fr" : "bg-en",
): FiscalAmounts | null {
  const input = invoiceInput(invoice, sellerCountry);
  return input && calculate(invoice, sellerCountry, language, input);
}

export async function subscriptionAmounts(stripe: Stripe, invoice: Stripe.Invoice, sellerCountry: string,
  language: DocumentLanguage, policy?: StripeInvoicing["euConsumerVat"]): Promise<FiscalAmounts | null> {
  const input = invoiceInput(invoice, sellerCountry);
  if (!input) return null;
  const country = input.customer.country;
  const consumer = policy && sellerCountry === "BG" && country !== "BG" && isEuCountry(country) &&
      invoice.total_taxes?.[0]?.taxability_reason === "standard_rated"
    ? await consumerTax(stripe, invoice, country, input.taxPoint, policy) : undefined;
  return calculate(invoice, sellerCountry, language, input, consumer);
}
