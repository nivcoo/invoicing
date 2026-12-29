import assert from "node:assert/strict";
import { test } from "node:test";
import fontkit from "@pdf-lib/fontkit";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFPage, PDFRawStream } from "pdf-lib";
import { pdfAssets, scriptFont } from "../assets.mjs";
import {
  creditReason, documentFormat, languageFor, renderDocument, serviceDescription, translationLanguages,
  type FiscalDocument,
} from "../src/index.js";
import { documentLabels } from "../src/labels.js";

const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="32"><circle cx="16" cy="16" r="15"/></svg>';
const time = Date.UTC(2026, 11, 1) / 1000;
const france = {
  legalForm: "SAS", registryCity: "Paris", shareCapitalCents: 500000, customerType: "business" as const,
  vatOnDebits: true, earlyPaymentDiscount: "Néant", latePaymentRate: "12 %", dueAt: time,
  serviceAt: time, customerBillingAddress: "BP 42, Lyon", sellerBillingAddress: "Paris", purchaseOrder: "BC-123",
};

function sample(country: string, preferred: string, credit: boolean): FiscalDocument {
  const language = languageFor(country, preferred);
  const number = country === "FR" ? "4000000001" : "3000000001";
  const amounts = credit ? { net: -2500, vat: -500, gross: -3000 } : { net: 2500, vat: 500, gross: 3000 };
  return {
    ...amounts, test: true, original: credit ? { number, issuedAt: time, reason: creditReason(language, true) } : null,
    issuedAt: time, taxPoint: time, number: credit ? String(Number(number) + 1) : number,
    seller: { country, address: "Rue Exemple", name: "Démo", registration: "123456782", vatId: country + "11123456782" },
    customer: { country: "FR", name: "Client", address: "Paris", registration: "987654324", vatId: "FR14987654324" },
    format: documentFormat(country, { language }), france: country === "FR" ? france : undefined,
    lines: [{
      ...amounts, kind: "services" as const, quantity: 1, rate: 20, start: time, end: time + 86400,
      description: serviceDescription(language, credit ? "credit" : "proration", "Pro"),
    }],
    currency: "EUR", taxReason: "standard",
  };
}

test("localized invoices and credits retain the issuer language and render with the bundled fonts", async () => {
  const brand = { ...await pdfAssets(logo), name: "Démo", footer: "Démo", logoWidth: 120, logoHeight: 28 };
  for (const country of ["BG", "FR"]) {
    for (const code of translationLanguages) {
      for (const credit of [false, true]) {
        const doc = sample(country, code, credit);
        const { primary, secondary } = documentLabels(doc.format!.language);
        const kind = credit ? "credit" : "invoice";
        const pdf = await PDFDocument.load(await renderDocument(doc, brand));
        const title = pdf.getTitle()!;
        assert.ok(title.includes(primary[kind]));
        if (secondary) assert.ok(title.includes(secondary[kind]));
        assert.equal(primary.locale, country === "FR" ? "fr-FR" : "bg-BG");
      }
    }
  }
});

test("French documents load fonts from customer text independently of their labels", async () => {
  const loaded: string[] = [];
  const brand = {
    ...await pdfAssets(logo, []), name: "Démo", footer: "Démo",
    async loadScript(code: string) {
      loaded.push(code);
      return scriptFont(code);
    },
  };
  const doc = sample("BG", "fr", false);
  doc.customer.name = "Олексій Коваль";
  doc.customer.address = "София, ул. България 3";
  await renderDocument(doc, brand);
  assert.deepEqual(loaded, []);
  doc.customer.address = "宮城県仙台市서울특별시 深圳市龙华区 القاهرة दिल्ली ঢাকা";
  const pdf = await PDFDocument.load(await renderDocument(doc, brand));
  assert.ok(pdf.getTitle()?.includes("Facture"));
  assert.deepEqual(loaded.sort(), ["ar", "bn", "hi", "ja", "ko", "zh"]);
});

test("invoices share a single issue and transaction date only on the issuer's local calendar day", async t => {
  const brand = { ...await pdfAssets(logo, []), name: "Démo", footer: "Démo" };
  const draw = t.mock.method(PDFPage.prototype, "drawText");
  async function render(doc: FiscalDocument) {
    draw.mock.resetCalls();
    await renderDocument(doc, brand);
    return draw.mock.calls.map(call => call.arguments[0]);
  }

  for (const [language, separate] of [
    ["fr", "Date de l’opération"],
    ["en", "Transaction date"],
  ]) {
    const doc = sample("BG", language, false);
    doc.taxPoint = time - 90 * 60;
    const values = await render(doc);
    const title = "Дата / Date";
    const field = draw.mock.calls.find(call => call.arguments[0] === title)?.arguments[1];
    assert.ok(field?.font && field.size && field.x);
    assert.ok(field.x + field.font.widthOfTextAtSize(title, field.size) < 466);
    assert.equal(values.filter(value => value === "01.12.2026").length, 1);
    assert.ok(values.includes("EUR"));

    doc.format!.dateFormat = "iso";
    doc.issuedAt = time + 22 * 3600;
    doc.taxPoint = doc.issuedAt - 1;
    const split = await render(doc);
    assert.ok(split.includes("Данъчно събитие / " + separate));
    assert.ok(split.includes("2026-12-01"));
    assert.ok(split.includes("2026-12-02"));
    assert.ok(!split.includes(title));

    const note = sample("BG", language, true);
    note.lines[0].start = note.lines[0].end = null;
    const credit = await render(note);
    assert.equal(credit.filter(value => value === "01.12.2026").length, 1);
    assert.ok(credit.includes("Данъчно събитие / " + separate));
    note.issuedAt = time + 22 * 3600;
    const delayed = await render(note);
    assert.ok(delayed.includes("01.12.2026"));
    assert.ok(delayed.includes("02.12.2026"));
    assert.ok(delayed.includes("Данъчно събитие / " + separate));
    note.original!.issuedAt = note.issuedAt;
    note.original!.transactionAt = time - 86400;
    note.original!.transactionOnly = true;
    const imported = await render(note);
    assert.ok(imported.includes("01.12.2026"));
    assert.ok(imported.some(value => value.endsWith("30.11.2026")));
    assert.ok(!imported.some(value => value.includes("02.12.2026")));
  }

  const french = sample("FR", "fr", false);
  french.taxPoint = time - 90 * 60;
  const values = await render(french);
  assert.ok(values.includes("Date d’émission"));
  assert.ok(values.includes("Date de l’opération"));
  assert.ok(values.includes("01/12/2026"));
  assert.ok(values.includes("30/11/2026"));
});

test("invoice payment dates use local days and keep the real issue timestamp", async t => {
  const brand = { ...await pdfAssets(logo, []), name: "Démo", footer: "Démo" };
  const doc = sample("BG", "fr", false);
  const draw = t.mock.method(PDFPage.prototype, "drawText");
  const paidAt = time - 90 * 60;
  doc.issuedAt = time + 22 * 3600;
  doc.taxPoint = paidAt - 86400;
  async function render(requestedAt?: number) {
    doc.invoiceDates = { paidAt, requestedAt };
    draw.mock.resetCalls();
    const pdf = await PDFDocument.load(await renderDocument(doc, brand));
    assert.equal(pdf.getCreationDate()?.getTime(), doc.issuedAt * 1000);
    return draw.mock.calls.map(call => call.arguments[0]);
  }

  for (const requestedAt of [paidAt, time, doc.issuedAt - 1]) {
    const values = await render(requestedAt);
    assert.ok(values.some(value => value.endsWith(" / Date de l’opération")));
    assert.equal(values.filter(value => value === "01.12.2026").length, 1);
    assert.ok(!values.includes("02.12.2026"));
    assert.ok(!values.some(value => value.includes("émission") || value.includes("Fait générateur")));
  }
  for (const requestedAt of [undefined, doc.issuedAt]) {
    const values = await render(requestedAt);
    assert.ok(values.some(value => value.endsWith(" / Date d’émission")));
    assert.ok(values.some(value => value.endsWith(" / Date de l’opération")));
    assert.ok(values.includes("01.12.2026"));
    assert.ok(values.includes("02.12.2026"));
    assert.ok(!values.includes("30.11.2026"));
  }
  draw.mock.resetCalls();
  doc.invoiceDates = { paidAt, transactionOnly: true };
  await renderDocument(doc, brand);
  const values = draw.mock.calls.map(call => call.arguments[0]);
  assert.ok(values.some(value => value.endsWith(" / Date de l’opération")));
  assert.ok(values.includes("01.12.2026"));
  assert.ok(!values.includes("02.12.2026"));
  for (const requestedAt of [0, paidAt - 1, time + 0.1, doc.issuedAt + 1])
    await assert.rejects(render(requestedAt), /Invalid invoice dates/);
});

test("rendering a null customer address requires a Bulgarian seller and an explicit exception", async () => {
  const brand = { ...await pdfAssets(logo, []), name: "Démo", footer: "Démo" };
  const options = { allowMissing: ["customer.address"] } as const;
  for (const credit of [false, true]) {
    const doc = sample("BG", "en", credit);
    doc.customer.address = null;
    await assert.rejects(renderDocument(doc, brand), /Invalid fiscal address/);
    const pdf = await PDFDocument.load(await renderDocument(doc, brand, options));
    assert.equal(pdf.getPageCount(), 1);
    const french = sample("FR", "en", credit);
    french.customer.address = null;
    await assert.rejects(renderDocument(french, brand, options), /Invalid fiscal address/);
  }
});

test("embedded TrueType subsets preserve odd glyph offsets", async () => {
  const brand = { ...await pdfAssets(logo, []), name: "Démo", footer: "Démo" };
  const pdf = await PDFDocument.load(await renderDocument(sample("BG", "en", false), brand));
  const fontFile = PDFName.of("FontFile2");
  let fonts = 0;
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || !object.has(fontFile)) continue;
    const stream = object.lookup(fontFile);
    assert.ok(stream instanceof PDFRawStream);
    const font = fontkit.create(decodePDFRawStream(stream).decode());
    assert.ok(font.getGlyph(1).path.bbox.width > 0);
    fonts++;
  }
  assert.equal(fonts, 2);
});

test("language selection, palette, font coverage and logo bounds are explicit", async () => {
  assert.equal(languageFor("FR", "fr-CA"), "fr");
  assert.equal(languageFor("BG", "pt_BR"), "bg-pt");
  assert.equal(languageFor("BG", "zh-CN"), "bg-zh");
  assert.equal(languageFor("BG", "unknown"), "bg-en");
  assert.throws(() => documentFormat("FR", { language: "bg-en" }));
  for (const key of ["accent", "ink", "muted", "rule", "paper"])
    assert.throws(() => documentFormat("BG", { [key]: "orange" }));
  const brand = { ...await pdfAssets(logo, ["en"]), name: "Démo", footer: "Démo" };
  assert.deepEqual(brand.scripts, {});
  await assert.rejects(renderDocument(sample("BG", "ja", false), brand), /unsupported fiscal text/);
  await assert.rejects(renderDocument(sample("FR", "en", false), { ...brand, logoWidth: 190 }), /logo dimensions/);
});
