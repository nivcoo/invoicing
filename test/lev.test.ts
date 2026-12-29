import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFPage } from "pdf-lib";
import { pdfAssets } from "../assets.mjs";
import { levEquivalent } from "../src/lev.js";
import type { FiscalDocument } from "../src/model.js";
import { renderDocument } from "../src/pdf.js";

const time = Date.parse("2025-09-20T12:00:00+03:00") / 1000;
const amounts = { net: 1000, vat: 200, gross: 1200 };
const invoice: FiscalDocument = {
  ...amounts, test: true, number: "0000000001", original: null, taxPoint: time, issuedAt: time,
  currency: "usd", taxReason: "standard",
  euro: { rate: { date: "2025-09-19", currency: "usd", unitsPerEuro: "1.1736" }, net: 852, vat: 170 },
  seller: { name: "Example", country: "BG", address: "Sofia", registration: "000000000", vatId: "BG000000000" },
  customer: { name: "Buyer", country: "BG", address: "Sofia", registration: null, vatId: null },
  lines: [{ ...amounts, kind: "services", description: "Service", rate: 20, quantity: 1, start: null, end: null }],
};

test("Bulgarian lev equivalents round once and follow the issuer's local issue date", () => {
  const cutoff = Date.parse("2025-12-31T22:00:00Z") / 1000;
  const euros = { ...invoice, currency: "eur", euro: undefined, issuedAt: cutoff - 1 };
  assert.deepEqual(levEquivalent(invoice), { net: 1667, vat: 333 });
  assert.deepEqual(levEquivalent(euros), { net: 1956, vat: 391 });
  assert.deepEqual(levEquivalent({ ...euros, net: -50000, vat: -10000 }), { net: -97792, vat: -19558 });
  assert.equal(levEquivalent({ ...euros, seller: { ...euros.seller, country: "FR" } }), null);
  assert.equal(levEquivalent({ ...euros, issuedAt: cutoff }), null);
  assert.equal(levEquivalent({ ...euros, issuedAt: cutoff, original: {
    number: invoice.number, issuedAt: time, reason: "Refund",
  } }), null);
  assert.throws(() => levEquivalent({ ...euros, net: Number.MAX_SAFE_INTEGER }), /range/);
});

test("a 2025 Bulgarian PDF keeps the original and EUR amounts alongside the lev equivalents", async t => {
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="32"><circle cx="16" cy="16" r="15"/></svg>';
  const brand = { ...await pdfAssets(logo, []), name: "Example", footer: "Example" };
  const draw = t.mock.method(PDFPage.prototype, "drawText");
  const pdf = await PDFDocument.load(await renderDocument(invoice, brand));
  assert.equal(pdf.getPageCount(), 1);
  const values = draw.mock.calls.map(call => call.arguments[0]);
  for (const value of ["12,00 USD", "8,52 EUR", "1,70 EUR", "1 EUR = 1,95583 BGN", "16,67 BGN", "3,33 BGN"])
    assert.ok(values.includes(value), value);
});
