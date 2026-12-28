import assert from "node:assert/strict";
import test from "node:test";
import { documentFormat } from "../src/format.js";
import { frenchMentions } from "../src/france.js";
import type { FiscalDocument, FiscalLine, FrenchTerms } from "../src/model.js";
import { documentTaxes } from "../src/tax.js";

const transition = Date.parse("2027-01-01T00:00:00+01:00") / 1000;
const reference = { number: "3000000000", issuedAt: transition - 1, reason: "Correction" };

function line(rate: number, kind: FiscalLine["kind"] = "services"): FiscalLine {
  const vat = Math.round(rate * 10);
  return { description: "Example", kind, rate, quantity: 1, start: null, end: null, net: 1000, vat, gross: 1000 + vat };
}

function invoice(...lines: FiscalLine[]): FiscalDocument & { france: FrenchTerms } {
  const net = lines.reduce((amount, item) => amount + item.net, 0);
  const vat = lines.reduce((amount, item) => amount + item.vat, 0);
  return {
    number: "3000000001", test: true, original: null, currency: "eur", taxReason: "standard",
    issuedAt: transition - 1, taxPoint: transition - 1, net, vat, gross: net + vat, lines,
    seller: { country: "FR", name: "Example SAS", registration: "000000000", vatId: "FR00000000000", address: "Paris" },
    customer: { country: "FR", name: "Buyer", address: "Lyon", registration: null, vatId: null },
    france: {
      legalForm: "SAS", registryCity: "Paris", shareCapitalCents: 500000, customerType: "individual",
      serviceAt: transition - 1, dueAt: transition, earlyPaymentDiscount: "Néant", vatOnDebits: true,
    },
  };
}

test("tax breakdown groups actual line amounts by rate and rejects unsupported domestic rates", () => {
  const doc = invoice(line(20), line(5.5), line(2.1), line(5.5, "goods"), line(10));
  assert.deepEqual(documentTaxes(doc).groups, [
    { rate: 20, net: 1000, vat: 200 }, { rate: 10, net: 1000, vat: 100 },
    { rate: 5.5, net: 2000, vat: 110 }, { rate: 2.1, net: 1000, vat: 21 },
  ]);
  assert.throws(() => documentTaxes(invoice(line(9))), /VAT rate/);
  doc.seller.country = "BG";
  assert.throws(() => documentTaxes(doc), /VAT rate/);
  doc.lines = [line(9), line(20)];
  assert.deepEqual(documentTaxes(doc).groups.map((item) => item.rate), [20, 9]);
});

test("zero and exempt treatments need explicit grounds on the document or on the untaxed line of a mixed sale", () => {
  for (const taxReason of ["zero_rate", "exempt"] as const) {
    const doc = invoice(line(0));
    doc.taxReason = taxReason;
    for (const taxBasis of [undefined, " ", "x".repeat(513)])
      assert.throws(() => documentTaxes({ ...doc, taxBasis }), /VAT treatment/);
    doc.taxBasis = "Ground supplied by the issuer";
    assert.equal(documentTaxes(doc).basis, doc.taxBasis);
    assert.throws(() => documentTaxes({ ...doc, lines: [line(20)] }), /VAT rate/);
  }
  const mixed = invoice(line(20), line(0, "goods"));
  mixed.taxBasis = "Document reference";
  assert.throws(() => documentTaxes(mixed), /line exemption/);
  mixed.lines[1].taxBasis = "Line reference";
  assert.deepEqual(documentTaxes(mixed).groups[1], { rate: 0, net: 1000, vat: 0 });
  mixed.lines[1].vat = 1;
  assert.throws(() => documentTaxes(mixed), /line VAT/);
});

test("only Bulgarian services use the default cross-border wording and reverse charge requires a customer VAT ID", () => {
  const doc = invoice(line(0));
  doc.taxReason = "reverse_charge";
  doc.seller.country = "BG";
  assert.throws(() => documentTaxes(doc), /VAT treatment/);
  doc.customer.vatId = "FR00999999999";
  assert.equal(documentTaxes(doc).serviceRule, true);
  doc.lines.push(line(0, "goods"));
  assert.throws(() => documentTaxes(doc), /VAT treatment/);
  doc.taxBasis = "Issuer reference";
  assert.equal(documentTaxes(doc).serviceRule, false);
  doc.customer.country = "US";
  doc.taxReason = "outside_eu";
  doc.lines = [line(0)];
  delete doc.taxBasis;
  assert.equal(documentTaxes(doc).serviceRule, true);
  doc.seller.country = "FR";
  assert.throws(() => documentTaxes(doc), /VAT treatment/);
});

test("discounts have the document sign and the credit can reverse the residual VAT cent", () => {
  const item = line(20);
  for (const invalid of [{ unit: " " }, { unit: "x".repeat(33) }, { discountNet: 0.1 }, { discountNet: -1 }, { taxBasis: "" }])
    assert.throws(() => documentTaxes(invoice({ ...item, ...invalid })), /line details/);
  assert.throws(() => documentTaxes(invoice({ ...item, net: 999, vat: 201 })), /line VAT/);
  const doc = invoice({ ...item, net: -999, vat: -201, gross: -1200, discountNet: -25 });
  doc.original = reference;
  assert.deepEqual(documentTaxes(doc).groups, [{ rate: 20, net: -999, vat: -201 }]);
  doc.lines[0].discountNet = 25;
  assert.throws(() => documentTaxes(doc), /line details/);
});

test("domestic French franchise uses the original issue date across the Paris year boundary", () => {
  const doc = invoice(line(0));
  doc.seller.vatId = null;
  doc.taxReason = "franchise";
  assert.match(documentTaxes(doc).basis!, /293 B du CGI/);
  assert.doesNotMatch(frenchMentions(doc).join(" "), /débits/);
  doc.issuedAt = transition;
  assert.match(documentTaxes(doc).basis!, /L\. 233-3 du CIBS/);
  assert.match(documentTaxes({ ...doc, original: reference }).basis!, /293 B du CGI/);
  doc.customer.country = "DE";
  assert.throws(() => documentTaxes(doc), /VAT treatment/);
  doc.seller.country = "BG";
  doc.customer.country = "FR";
  assert.throws(() => documentTaxes(doc), /VAT treatment/);
});

test("French individual sellers have a single legal designation and no company capital", () => {
  const doc = invoice(line(20));
  doc.france.enterpriseType = "individual";
  doc.france.legalForm = "EI";
  doc.seller.name = "Example";
  assert.throws(() => frenchMentions(doc), /individual seller/);
  delete doc.france.shareCapitalCents;
  delete doc.france.registryCity;
  assert.equal(frenchMentions(doc)[0], "Example EI · SIREN 000000000");
  doc.seller.name = "Entrepreneur individuel Example";
  assert.equal(frenchMentions(doc)[0], "Entrepreneur individuel Example · SIREN 000000000");
  doc.france.legalForm = "SAS";
  assert.throws(() => frenchMentions(doc), /individual seller/);
  doc.france.enterpriseType = "company";
  assert.throws(() => frenchMentions(doc), /company details/);
});

test("services, goods and mixed transactions select their own dates, delivery and VAT-on-debits wording", () => {
  const doc = invoice(line(20));
  const text = () => frenchMentions(doc).join("\n");
  assert.match(text(), /Example SAS · Capital social 5 000,00 EUR · RCS Paris 000000000/);
  assert.match(text(), /Prestations de services\nOption .*débits/);
  assert.match(text(), /Date de prestation 31\/12\/2026/);
  assert.match(text(), /Échéance 01\/01\/2027/);
  assert.doesNotMatch(text(), /40 EUR/);
  doc.france.vatOnDebits = false;
  assert.doesNotMatch(text(), /débits/);
  doc.france.vatOnDebits = true;
  doc.france.deliveryAddress = "Lille";
  assert.throws(text, /billing details/);
  doc.lines = [line(20, "goods")];
  assert.match(text(), /Livraisons de biens\nAdresse de livraison Lille/);
  assert.match(text(), /Date de livraison 31\/12\/2026/);
  assert.doesNotMatch(text(), /débits/);
  doc.france.customerBillingAddress = " LILLE  ";
  assert.doesNotMatch(text(), /Adresse de livraison/);
  doc.lines.push(line(20));
  doc.format = documentFormat("FR", { language: "fr-en", dateFormat: "iso" });
  assert.match(text(), /Livraisons de biens et prestations de services \/ Supply of goods and services/);
  assert.match(text(), /débits \/ Option to pay VAT/);
  assert.match(text(), /Date de l’opération \/ Transaction date 2026-12-31/);
});

test("French B2B terms require consistent identifiers and payment conditions, omitted on credits", () => {
  const doc = invoice(line(20));
  doc.france.customerType = "business";
  doc.france.customerSiren = "999999999";
  assert.throws(() => frenchMentions(doc), /billing details/);
  doc.customer.registration = doc.france.customerSiren;
  assert.throws(() => frenchMentions(doc), /customer details/);
  doc.france.latePaymentRate = "12 %";
  doc.customer.vatId = "FR00111111111";
  assert.throws(() => frenchMentions(doc), /customer details/);
  doc.customer.vatId = "FR00999999999";
  assert.match(frenchMentions(doc).join(" "), /12 %.*40 EUR/);
  assert.doesNotMatch(frenchMentions({ ...doc, original: reference }).join(" "), /12 %|40 EUR|Échéance/);
});
