import assert from "node:assert/strict";
import test from "node:test";
import type Stripe from "stripe";
import { creditAmounts, creditReason, serviceDescription, translationLanguages, type FiscalDocument } from "../src/index.js";
import {
  fiscalInvoice, invoiceAmounts, reconcileFiscalPage, refundDocuments, stripeCredit, verifyReverseCharge, type StripeInvoicing,
} from "../src/stripe/index.js";

const seller = {
  name: "Peak Example Ltd", address: "1 Test St, Sofia", country: "BG", registration: "000000000", vatId: "BG000000000",
};

const start = 1800000000;
const end = start + 2592000;

function tax(amount: number, net: number, reason = "standard_rated") {
  return {
    amount, tax_behavior: "inclusive", tax_rate_details: { tax_rate: "txr_example" },
    taxability_reason: reason, taxable_amount: net, type: "tax_rate_details",
  };
}

function invoice(country = "BG", reason = "standard_rated", vat = 100) {
  const taxes = [tax(vat, 600 - vat, reason)];
  return {
    id: "in_example", status: "paid", livemode: false, currency: "eur", amount_paid: 600, amount_due: 600,
    amount_remaining: 0, starting_balance: 0, ending_balance: 0, total: 600, total_excluding_tax: 600 - vat,
    status_transitions: { finalized_at: start, paid_at: start + 60 },
    automatic_tax: { enabled: true, status: "complete" }, total_taxes: taxes,
    customer: { id: "cus_example", name: "Changed after payment" }, customer_name: "Example Studio",
    customer_address: { line1: "Example Street 1", city: "Example City", postal_code: country === "FR" ? "75001" : "1000", country },
    customer_tax_ids: [],
    lines: { has_more: false, data: [{
      id: "il_example", invoice: "in_example", description: "Peak Pro", quantity: 1, currency: "eur",
      period: { start, end }, amount: 600, subtotal: 600 - vat, taxes: structuredClone(taxes),
    }] },
  } as unknown as Stripe.Invoice;
}

function original(input = invoice()): FiscalDocument {
  return {
    ...invoiceAmounts(input)!, number: "3000000001", test: true, issuedAt: start + 90, seller, original: null,
  };
}

test("Stripe rejects another provider before reading the ledger or contacting Stripe", async () => {
  const config = { provider: "manual" } as unknown as StripeInvoicing;
  const stripe = {} as Stripe;
  const account = { id: "buyer", owner_user_id: "owner", stripe_customer: "cus_example" };
  const event = { id: "evt_test", object_id: "re_test", kind: "refund.created" } as const;
  const mismatch = /Invalid Stripe invoice provider/;
  await assert.rejects(fiscalInvoice(config, stripe, account, event.id, invoice()), mismatch);
  await assert.rejects(refundDocuments(config, stripe, account, event, {
    charge: null, paymentIntent: null, amount: 600, currency: "eur", invoices: [],
  }), mismatch);
  await assert.rejects(stripeCredit(config, stripe, account, { ...event, kind: "credit_note.created" }), mismatch);
  await assert.rejects(reconcileFiscalPage(config, () => stripe, async () => {}), mismatch);
});

test("inclusive billing freezes the invoice recipient, tax point and service period before payment", () => {
  const input = invoice();
  input.customer_tax_ids = [{ type: "bg_uic", value: "000000000" }, { type: "eu_vat", value: "BG000000000" }];
  const amounts = invoiceAmounts(input);
  assert.deepEqual(amounts, {
    customer: {
      name: "Example Studio", address: "Example Street 1, 1000, Example City",
      country: "BG", vatId: "BG000000000", registration: "000000000",
    },
    currency: "eur", taxReason: "standard", taxPoint: start, gross: 600, net: 500, vat: 100,
    lines: [{ description: "Абонамент / Peak Pro", kind: "services", quantity: 1, start, end, rate: 20, gross: 600, net: 500, vat: 100 }],
  });
  input.status = "open";
  input.amount_remaining = 600;
  input.amount_paid = 0;
  input.status_transitions.paid_at = null;
  assert.deepEqual(invoiceAmounts(input), amounts);
});

test("customer balance is payment, discounts reduce consideration once and free trials are skipped", () => {
  const input = invoice();
  input.starting_balance = -700;
  input.ending_balance = -100;
  input.amount_paid = input.amount_due = 0;
  const line = input.lines.data[0];
  line.amount = 720;
  line.subtotal = 620;
  line.discount_amounts = [{ amount: 120, discount: "di_example" }];
  line.pretax_credit_amounts = [{ ...line.discount_amounts[0], type: "discount" }];
  const amounts = invoiceAmounts(input)!;
  assert.equal(amounts.gross, 600);
  assert.equal(amounts.vat, 100);
  assert.equal(amounts.lines[0].discountNet, 100);
  line.pretax_credit_amounts = [];
  assert.deepEqual(invoiceAmounts(input), amounts);
  line.discount_amounts = [];
  line.pretax_credit_amounts = [{ amount: 120, type: "credit_balance_transaction", credit_balance_transaction: "cbtxn_example" }];
  assert.equal(invoiceAmounts(input)?.lines[0].discountNet, undefined);
  const trial = invoice();
  trial.amount_paid = trial.amount_due = trial.total = trial.total_excluding_tax = 0;
  trial.total_taxes = [];
  trial.lines.data = [];
  assert.equal(invoiceAmounts(trial), null);
});

test("inclusive discounts reconcile the original net price with Stripe's rounded tax on the reduced amount", () => {
  const input = invoice();
  input.total = input.amount_paid = input.amount_due = 430;
  input.total_excluding_tax = 358;
  Object.assign(input.total_taxes![0], { amount: 72, taxable_amount: 358 });
  const line = input.lines.data[0];
  line.amount = 614;
  line.subtotal = 542;
  line.pretax_credit_amounts = [{ amount: 184, discount: "di_example", type: "discount" }];
  line.taxes = input.total_taxes;
  const item = invoiceAmounts(input)!.lines[0];
  assert.deepEqual([item.discountNet, item.net, item.vat, item.gross], [154, 358, 72, 430]);
  const exempt = invoice("US", "not_collecting", 0);
  const foreign = exempt.lines.data[0];
  foreign.amount = foreign.subtotal = 1200;
  foreign.pretax_credit_amounts = [{ amount: 600, discount: "di_foreign", type: "discount" }];
  const untaxed = invoiceAmounts(exempt)!.lines[0];
  assert.deepEqual([untaxed.discountNet, untaxed.net, untaxed.vat, untaxed.gross], [600, 600, 0, 600]);
});

test("an upgrade preserves both signed prorations and Stripe's allocation of invoice rounding", () => {
  const input = invoice();
  const change = (id: string, amount: number, vat: number) => ({
    ...input.lines.data[0], id, amount, subtotal: amount - vat,
    taxes: [tax(vat, amount - vat)], parent: { subscription_item_details: { proration: true } },
  } as Stripe.InvoiceLineItem);
  input.lines.data = [change("il_unused", -302, -50), change("il_remaining", 902, 150)];
  const doc = original(input);
  assert.deepEqual(doc.lines.map((l) => [l.net, l.vat, l.gross]), [[-252, -50, -302], [752, 150, 902]]);
  const credit = creditAmounts(doc, 0, 600, end);
  assert.deepEqual(credit.lines.map((l) => [l.net, l.vat, l.gross]), [[252, 50, 302], [-752, -150, -902]]);
  assert.equal(credit.vat, -100);
  input.lines.data[0].parent = null;
  assert.throws(() => invoiceAmounts(input), /proration/);
});

test("EU reverse charge requires the exact verified EU VAT ID and Stripe's reverse-charge treatment", async () => {
  const input = invoice("FR", "reverse_charge", 0);
  assert.throws(() => invoiceAmounts(input), /VAT review/);
  input.customer_tax_ids = [{ type: "eu_vat", value: "FR00000000000" }];
  const amounts = invoiceAmounts(input)!;
  assert.equal(amounts.taxReason, "reverse_charge");
  assert.equal(amounts.lines[0].rate, 0);
  const verify = (value: string, status: string) => verifyReverseCharge({
    customers: {
      async *listTaxIds(id: string) {
        assert.equal(id, "cus_example");
        yield { type: "eu_vat", value, verification: { status }, livemode: false };
      },
    },
  } as unknown as Stripe, input, amounts);
  await assert.rejects(verify("FR00000000001", "verified"), /not verified/);
  await assert.rejects(verify("FR00000000000", "pending"), /not verified/);
  await verify("FR00000000000", "verified");
  assert.throws(() => invoiceAmounts(invoice("FR", "not_collecting", 0)), /VAT review/);
  assert.equal(invoiceAmounts(invoice("US", "not_collecting", 0))?.taxReason, "outside_eu");
});

test("a domestic French subscription uses the inclusive standard rate independently of the document language", () => {
  const input = invoice("FR");
  input.account_country = "FR";
  input.customer_tax_exempt = "none";
  for (const postal of ["01000", "20000", "75001", "95000"]) {
    input.customer_address!.postal_code = postal;
    const amounts = invoiceAmounts(input, "FR", "fr")!;
    assert.equal(amounts.taxReason, "standard");
    assert.deepEqual([amounts.lines[0].rate, amounts.net, amounts.vat, amounts.gross], [20, 500, 100, 600]);
  }
  input.customer_tax_ids = [{ type: "eu_vat", value: "FR00000000000" }];
  const company = invoiceAmounts(input, "FR", "fr-en")!;
  assert.equal(company.vat, 100);
  assert.equal(company.customer.vatId, "FR00000000000");
  assert.equal(company.customer.registration, null);
  input.customer_tax_ids.push({ type: "fr_siret", value: "00000000000000" });
  assert.equal(invoiceAmounts(input, "FR", "fr")?.customer.registration, "000000000");
  input.customer_tax_ids.push({ type: "fr_siret", value: "11111111111111" });
  assert.throws(() => invoiceAmounts(input, "FR", "fr"), /Ambiguous French/);
  input.customer_tax_ids.pop();
  assert.throws(() => invoiceAmounts(input, "BG", "fr"), /Unexpected foreign tax/);
  assert.throws(() => invoiceAmounts(input, "DE", "fr"), /Unsupported VAT jurisdiction/);
});

test("French sellers send foreign, overseas, exempt and ambiguous VAT cases to review", () => {
  for (const input of [
    invoice("BG"), invoice("DE", "reverse_charge", 0), invoice("US", "not_collecting", 0), invoice("GP"),
    invoice("FR", "reduced_rated", 55), invoice("FR", "customer_exempt", 0), invoice("FR", "standard_rated", 99),
  ]) assert.throws(() => invoiceAmounts(input, "FR"), /VAT/);
  const domestic = invoice("FR");
  for (const postal_code of [null, "", "7500", "00000", "97100", "97200", "97300", "97400", "97600", "98000", "98800"]) {
    const input = invoice("FR");
    input.customer_address!.postal_code = postal_code;
    assert.throws(() => invoiceAmounts(input, "FR"), /VAT review/);
  }
  for (const change of [
    { account_country: "BE" }, { customer_tax_exempt: "exempt" }, { customer_tax_exempt: "reverse" },
    { customer_tax_ids: [{ type: "eu_vat", value: "DE000000000" }] },
    { customer_shipping: { address: { country: "FR", postal_code: "97400" } } },
    { shipping_details: { address: { country: "DE", postal_code: "10115" } } },
    { total_taxes: [tax(50, 250), tax(50, 250)] },
    { total_taxes: [{ ...tax(100, 500), tax_behavior: "exclusive" }] },
  ]) assert.throws(() => invoiceAmounts({ ...domestic, ...change } as Stripe.Invoice, "FR"));
});

test("service, proration and partial credit descriptions follow the frozen document language", () => {
  for (const [language, service, proration] of [
    ["bg-en", "Абонамент / ", "Преизчисление / "],
    ["bg-fr", "Абонамент / Abonnement ", "Преизчисление / Prorata d’abonnement "],
    ["fr", "Abonnement ", "Prorata d’abonnement "],
    ["fr-en", "Abonnement / Subscription ", "Prorata d’abonnement / Subscription proration "],
  ] as const) {
    const country = language.startsWith("fr") ? "FR" : "BG";
    const input = invoice(country);
    const doc: FiscalDocument = {
      ...original(), ...invoiceAmounts(input, country, language)!, seller: { ...seller, country },
      format: { language, pageSize: "A4", dateFormat: "dmy", accent: "#000000" },
    };
    assert.equal(doc.lines[0].description, service + "Peak Pro");
    assert.equal(creditAmounts(doc, 0, 100, end).lines[0].description, doc.lines[0].description);
    assert.equal(creditAmounts(doc, 0, 600, end).lines[0].description, doc.lines[0].description);
    Object.assign(input.lines.data[0], { parent: { subscription_item_details: { proration: true } } });
    assert.equal(invoiceAmounts(input, country, language)?.lines[0].description, proration + "Peak Pro");
  }
  assert.equal(creditAmounts(original(), 0, 100, end).lines[0].description, "Абонамент / Peak Pro");
});

test("service labels and credit reasons share one translation across both issuer profiles", () => {
  const bgReason = "Намаление на цената на абонамента / ";
  assert.equal(creditReason("bg-en", true), bgReason + "Subscription refund");
  assert.equal(creditReason("bg-en", false), bgReason + "Subscription price reduction");
  assert.equal(creditReason("bg-fr", true), bgReason + "Remboursement de l’abonnement");
  assert.equal(creditReason("bg-fr", false), bgReason + "Réduction du prix de l’abonnement");
  for (const language of translationLanguages) {
    const bg = `bg-${language}` as const;
    const fr = language === "fr" ? "fr" : `fr-${language}` as const;
    const name = "Peak $&";
    for (const key of ["service", "proration", "credit"] as const) {
      const bulgarian = serviceDescription(bg, key, name);
      const french = serviceDescription(fr, key, name);
      assert.match(bulgarian, /^[А-Яа-я ]+ \/ /);
      assert.ok(french.startsWith(serviceDescription("fr", key, name).split(name)[0]));
      assert.ok(french.includes(name) && bulgarian.includes(name));
      if (language !== "en" || key === "credit") assert.equal(bulgarian.split(" / ")[1], french.split(" / ").at(-1));
    }
    for (const refund of [true, false]) {
      const translated = creditReason(bg, refund).slice(bgReason.length);
      assert.ok(translated && translated !== "undefined");
      const local = creditReason("fr", refund);
      assert.equal(creditReason(fr, refund), fr === "fr" ? local : local + " / " + translated);
    }
  }
});

test("incomplete or inconsistent invoices cannot be issued", () => {
  for (const change of [
    { status: "draft" }, { total_excluding_tax: null }, { automatic_tax: { enabled: false } },
    { total_taxes: [] }, { amount_paid: 100 }, { post_payment_credit_notes_amount: 601 },
    { customer_name: null }, { customer_address: null }, { currency: "usd" }, { starting_balance: -1 },
    { lines: { ...invoice().lines, has_more: true } },
  ]) assert.throws(() => invoiceAmounts(Object.assign(invoice(), change)));
  assert.throws(() => invoiceAmounts(invoice("BG", "standard_rated", 99)), /Bulgarian VAT/);
  for (const change of [
    { currency: "usd" }, { amount: 599 }, { quantity_decimal: "1.5" }, { taxes: [] },
    { taxes: [tax(99, 501)] }, { taxes: [tax(100, 500, "not_collecting")] },
  ]) {
    const input = invoice();
    Object.assign(input.lines.data[0], change);
    assert.throws(() => invoiceAmounts(input));
  }
});

test("partial credit notes draw only on remaining VAT and never over-credit", () => {
  const doc = original();
  let net = 0;
  let vat = 0;
  for (let previous = 0; previous < doc.gross; previous++) {
    const credit = creditAmounts(doc, previous, 1, end, { creditedVat: 0 - vat });
    assert.equal(credit.gross, -1);
    assert.equal(credit.net + credit.vat, -1);
    assert.equal(credit.lines[0].vat, credit.vat);
    assert.ok(credit.net <= 0 && credit.vat <= 0 && !Object.is(credit.net, -0) && !Object.is(credit.vat, -0));
    net += credit.net;
    vat += credit.vat;
    assert.ok(Math.abs(vat + (previous + 1) / 6) < 1);
    if (previous === 399) {
      const remainder = creditAmounts(doc, 400, 200, end, { creditedVat: 0 - vat });
      assert.equal(vat + remainder.vat, -100);
      assert.ok(Math.abs(remainder.vat + 200 / 6) < 1);
    }
  }
  assert.deepEqual([net, vat], [-500, -100]);
  for (const [before, amount] of [[0, 0], [0, -1], [1, 600], [-1, 1], [600, 1], [0, 1.5]])
    assert.throws(() => creditAmounts(doc, before, amount, end), /Invalid fiscal credit/);
  for (const [before, creditedVat] of [[0, 1], [1, -1], [500, 101], [599, 90], [1, 0.1]])
    assert.throws(() => creditAmounts(doc, before, 1, end, { creditedVat }), /Invalid fiscal credit history/);
});
