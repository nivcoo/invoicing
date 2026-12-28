import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type Stripe from "stripe";
import { pdfAssets } from "../assets.mjs";
import { invoiceSchema } from "../schema.mjs";
import { existingDocument } from "../src/ledger.js";
import { sqliteDatabase } from "../src/sqlite.js";
import { fiscalInvoice, refundDocuments, type StripeInvoicing } from "../src/stripe/index.js";
import { subscriptionAmounts } from "../src/stripe/amounts.js";
import { documentTaxes } from "../src/tax.js";

const start = 1800000000;
const account = { id: "buyer", owner_user_id: "owner", stripe_customer: "cus_example" };
const oss = { ossFrom: start };

function invoice(country = "DE", vat = 100, reason = "standard_rated") {
  const taxes = [{
    type: "tax_rate_details", tax_rate_details: { tax_rate: "txr_example" },
    taxability_reason: reason, tax_behavior: "inclusive", amount: vat, taxable_amount: 600 - vat,
  }];
  return {
    id: "in_example", account_country: "BG", status: "paid", livemode: false, currency: "eur",
    parent: { subscription_details: { subscription: "sub_example" } },
    amount_paid: 600, amount_due: 600, amount_remaining: 0, starting_balance: 0, ending_balance: 0,
    total: 600, total_excluding_tax: 600 - vat, total_taxes: taxes,
    status_transitions: { finalized_at: start, paid_at: start + 60 },
    automatic_tax: { enabled: true, status: "complete" },
    customer: account.stripe_customer, customer_name: "Example", customer_tax_ids: [], customer_tax_exempt: "none",
    customer_address: { line1: "Example Street 1", city: "Example City", postal_code: "75001", country },
    lines: { has_more: false, data: [{
      id: "il_example", invoice: "in_example", description: "Plan", quantity: 1, currency: "eur",
      period: { start, end: start + 2592000 }, amount: 600, subtotal: 600 - vat, taxes: structuredClone(taxes),
      pricing: { price_details: { price: "price_example" } },
    }] },
  } as unknown as Stripe.Invoice;
}

function client(overrides: Partial<Stripe.TaxRate> = {}) {
  const calls: string[] = [];
  const stripe = { taxRates: {
    async retrieve(id: string) {
      calls.push(id);
      return {
        id: "txr_example", object: "tax_rate", livemode: false, inclusive: true, country: "DE",
        tax_type: "vat", rate_type: "percentage", percentage: 19, effective_percentage: 19, ...overrides,
      };
    },
  } } as unknown as Stripe;
  return { calls, stripe };
}

test("the Bulgarian small-seller option is explicit and uses 20% including tax before the cutoff", async () => {
  const { calls, stripe } = client();
  await assert.rejects(subscriptionAmounts(stripe, invoice(), "BG", "bg-en"), /foreign tax/);
  for (const ossFrom of [null, start + 1]) {
    const amounts = await subscriptionAmounts(stripe, invoice(), "BG", "bg-en", { ossFrom });
    assert.deepEqual(amounts?.euConsumerVat, { scheme: "small_seller", country: "BG" });
    assert.deepEqual([amounts?.customer.country, amounts?.taxPoint, amounts?.lines[0].rate, amounts?.vat],
      ["DE", start, 20, 100]);
    await assert.rejects(subscriptionAmounts(stripe, invoice("DE", 96), "BG", "bg-en", { ossFrom }), /consumer VAT/);
  }
  assert.deepEqual(calls, []);
});

async function ledger(t: TestContext): Promise<StripeInvoicing> {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><path d="M1 1L4 8L4 1Z"/></svg>';
  return {
    db: sqliteDatabase(sql), provider: "stripe", firstNumber: 3000000001, test: true, archive: null,
    seller: { country: "BG", name: "Example", registration: "000000000", vatId: "BG000000000", address: "Sofia" },
    brand: { ...await pdfAssets(svg, ["en"]), name: "Example", footer: "example.test" },
    euConsumerVat: oss, acceptsPrices: async (ids) => ids.length === 1 && ids[0] === "price_example",
    async notify() {},
  };
}

test("Stripe invoice currency must match both the listed price and every line before conversion", async (t) => {
  const config = await ledger(t);
  const { stripe } = client();
  const input = invoice("US", 0, "not_collecting");
  input.currency = "usd";
  const rate = { date: "2027-01-14", currency: "usd", unitsPerEuro: "1.2000" } as const;
  let currency = "eur";
  config.acceptsPrices = async (ids, value) => ids[0] === "price_example" && currency === value;
  config.loadEuroRate = async () => rate;
  await assert.rejects(fiscalInvoice(config, stripe, account, "evt", input), /subscription price/);
  currency = "usd";
  await assert.rejects(fiscalInvoice(config, stripe, account, "evt", input), /invoice line/);
  input.lines.data[0].currency = "usd";
  const doc = await fiscalInvoice(config, stripe, account, "evt", input);
  assert.deepEqual(doc?.euro, { rate, net: 500, vat: 0 });
  assert.equal(doc?.taxReason, "outside_eu");
});

test("OSS requires a readable Stripe rate before numbering and keeps the original treatment on replay", async (t) => {
  const config = await ledger(t);
  const { stripe, calls } = client();
  const input = invoice("DE", 96);
  const denied = { taxRates: { async retrieve() { throw new Error("403"); } } } as unknown as Stripe;
  await assert.rejects(fiscalInvoice(config, denied, account, "evt_paid", input), /403/);
  assert.equal(await existingDocument(config, account, input.id, input.id), null);
  const doc = await fiscalInvoice(config, stripe, account, "evt_paid", input);
  assert.ok(doc);
  assert.equal(doc.number, "3000000001");
  assert.deepEqual(doc.euConsumerVat, { scheme: "oss", country: "DE" });
  assert.deepEqual(documentTaxes(doc).groups, [{ rate: 19, net: 504, vat: 96 }]);
  assert.throws(() => documentTaxes({ ...doc, euConsumerVat: { scheme: "oss", country: "FR" } }), /jurisdiction/);
  assert.throws(() => documentTaxes({ ...doc, euConsumerVat: { scheme: "small_seller", country: "BG" } }), /VAT rate/);
  assert.deepEqual(await fiscalInvoice(config, stripe, account, "evt_repeat", input), doc);
  config.euConsumerVat = { ossFrom: null };
  assert.deepEqual(await fiscalInvoice(config, stripe, account, "evt_new_policy", input), doc);
  assert.deepEqual(calls, ["txr_example"]);
});

test("an OSS-era refund of a pre-cutoff sale reverses Bulgarian VAT and never fetches a rate", async (t) => {
  const config = await ledger(t);
  config.euConsumerVat = { ossFrom: null };
  const input = invoice();
  const { stripe, calls } = client();
  const doc = await fiscalInvoice(config, stripe, account, "evt_paid", input);
  assert.ok(doc);
  assert.deepEqual(documentTaxes(doc).groups, [{ rate: 20, net: 500, vat: 100 }]);
  config.euConsumerVat = { ossFrom: start + 1 };
  const refund = {
    id: "re_example", currency: "eur", amount: 300, charge: "ch_example", payment_intent: "pi_example",
    created: start + 3600, status: "succeeded",
  };
  Object.assign(stripe, { invoices: { retrieve: async () => input }, refunds: { retrieve: async () => refund } });
  await refundDocuments(config, stripe, account, { id: "evt_refund", object_id: refund.id, kind: "refund.created" }, {
    charge: refund.charge, paymentIntent: refund.payment_intent, amount: refund.amount, currency: refund.currency,
    invoices: [{ id: input.id, subscription: "sub_example" }],
  });
  const credit = await existingDocument(config, account, refund.id, input.id);
  assert.ok(credit);
  assert.equal(credit.original?.number, doc.number);
  assert.equal(credit.taxPoint, refund.created);
  assert.deepEqual(credit.euConsumerVat, { scheme: "small_seller", country: "BG" });
  assert.deepEqual(documentTaxes(credit).groups, [{ rate: 20, net: -250, vat: -50 }]);
  assert.deepEqual(calls, []);
});

test("OSS accepts fractional effective VAT and rejects conflicting rates, taxes and line references", async () => {
  const fi = client({ country: "FI", percentage: 25.5, effective_percentage: 25.5 });
  const valid = await subscriptionAmounts(fi.stripe, invoice("FI", 122), "BG", "bg-fr", oss);
  assert.equal(valid?.lines[0].rate, 25.5);
  for (const overrides of [
    { country: "BG" }, { id: "txr_other" }, { livemode: true }, { inclusive: false }, { tax_type: "sales_tax" },
    { rate_type: "flat_amount" }, { effective_percentage: null }, { effective_percentage: 0 },
    { effective_percentage: 19.001, percentage: 19.001 }, { percentage: 20 },
  ] satisfies Partial<Stripe.TaxRate>[]) {
    const { stripe } = client(overrides);
    await assert.rejects(subscriptionAmounts(stripe, invoice("DE", 96), "BG", "bg-en", oss), /OSS VAT/);
  }
  const { stripe } = client();
  await assert.rejects(subscriptionAmounts(stripe, invoice("FR"), "BG", "bg-en", oss), /OSS VAT/);
  await assert.rejects(subscriptionAmounts(stripe, invoice("DE", 100), "BG", "bg-en", oss), /consumer VAT/);
  const mismatch = invoice("DE", 96);
  mismatch.lines.data[0].taxes![0].tax_rate_details!.tax_rate = "txr_other";
  await assert.rejects(subscriptionAmounts(stripe, mismatch, "BG", "bg-en", oss), /line tax/);
});

test("ambiguous EU sales stay in review before any Stripe rate lookup", async () => {
  const { stripe, calls } = client();
  const tax = invoice().total_taxes![0];
  for (const patch of [
    { customer_tax_ids: [{ type: "eu_vat", value: "DE000000000" }] }, { customer_tax_ids: null },
    { customer_business_name: "Company" }, { customer_tax_exempt: "exempt" }, { customer_tax_exempt: "reverse" },
    { shipping_details: { address: { country: "IT" } } }, { customer_shipping: { address: { country: "FR" } } },
    { total_taxes: [tax, tax] }, { total_taxes: [{ ...tax, tax_behavior: "exclusive" }] },
    { total_taxes: [{ ...tax, tax_rate_details: null }] }, { automatic_tax: { enabled: true, status: "failed" } },
    { total_taxes: [{ ...tax, tax_rate_details: { tax_rate: "txr_" } }] },
  ]) await assert.rejects(subscriptionAmounts(stripe, Object.assign(invoice(), patch), "BG", "bg-en", oss));
  for (const reason of ["not_collecting", "reverse_charge", "customer_exempt", "zero_rated"])
    await assert.rejects(subscriptionAmounts(stripe, invoice("DE", 0, reason), "BG", "bg-en", oss), /VAT review/);
  for (const ossFrom of [-1, 0.1, NaN])
    await assert.rejects(subscriptionAmounts(stripe, invoice(), "BG", "bg-en", { ossFrom }), /VAT review/);
  assert.deepEqual(calls, []);
});

test("OSS does not modify domestic, non-EU, reverse-charge or French issuer rules", async () => {
  const { stripe, calls } = client();
  const company = invoice("DE", 0, "reverse_charge");
  company.customer_tax_ids = [{ type: "eu_vat", value: "DE000000000" }];
  for (const [input, expected] of [
    [company, "reverse_charge"], [invoice("BG"), "standard"], [invoice("US", 0, "not_collecting"), "outside_eu"],
  ] as const) {
    const amounts = await subscriptionAmounts(stripe, input, "BG", "bg-en", oss);
    assert.equal(amounts?.taxReason, expected);
    assert.equal(amounts?.euConsumerVat, undefined);
  }
  const domestic = invoice("FR");
  domestic.account_country = "FR";
  assert.equal((await subscriptionAmounts(stripe, domestic, "FR", "fr", oss))?.euConsumerVat, undefined);
  await assert.rejects(subscriptionAmounts(stripe, invoice(), "FR", "fr", oss), /French sale/);
  assert.deepEqual(calls, []);
});
