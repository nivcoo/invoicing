import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { pdfAssets } from "../assets.mjs";
import { PDFDocument } from "pdf-lib";
import { invoiceSchema } from "../schema.mjs";
import {
  invoiceSeries, isInvoiceNumber, priceLine, invoiceTotals, existingDocument, fiscalHistory, fiscalInvoiceNumber, issueCredit, issueInvoice, readDocumentPdf, salesJournalCsv,
  type FiscalAmounts, type Invoicing,
} from "../src/index.js";
import { sqliteDatabase } from "../src/sqlite.js";

test("the SQLite adapter keeps bytes and distinguishes empty results from missing columns", async (t) => {
  const sqlite = new DatabaseSync(":memory:", { readBigInts: true, returnArrays: true });
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE documents (id INTEGER PRIMARY KEY, pdf BLOB)");
  const db = sqliteDatabase(sqlite);
  const bytes = new Uint8Array([0, 1, 128, 255]);
  const insert = db.prepare("INSERT OR IGNORE INTO documents (id, pdf) VALUES (?1, ?2)");
  assert.equal((await insert.bind(3000000001, bytes).run()).meta.changes, 1);
  assert.equal((await insert.bind(3000000001, null).run()).meta.changes, 0);
  const query = db.prepare("SELECT id, pdf FROM documents WHERE id = ?");
  const found = query.bind(3000000001);
  assert.deepEqual(await found.first<Uint8Array>("pdf"), bytes);
  assert.equal((await found.all<{ id: number }>()).results[0].id, 3000000001);
  assert.equal(await query.bind(3000000002).first(), null);
  assert.equal(await db.prepare("SELECT NULL AS value").bind().first("value"), null);
  await assert.rejects(found.first("missing"), /Missing invoice query column/);
  await assert.rejects(db.prepare("SELECT 1e999 AS amount").bind().all(), /Invalid invoice query value/);
});

async function ledger(t: TestContext, firstNumber: number, country = "BG", numbering?: Invoicing["numbering"]) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 15, 12) });
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(await invoiceSchema(firstNumber, country, numbering));
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="30"><path d="M0 30L50 0L100 30Z"/></svg>';
  const { fonts, wordmark } = await pdfAssets(logo);
  const notices: string[] = [];
  const config: Invoicing = {
    db: sqliteDatabase(sqlite), provider: "first", test: true, firstNumber, numbering, archive: null,
    brand: { name: "Peak", wordmark, fonts, footer: "Peak · peak.example" },
    seller: { name: "Peak Example Ltd", address: "1 Test St, Sofia", country: "BG", registration: "000000000", vatId: "BG000000000" },
    async notify(account, number) { notices.push(account.id + "/" + number); },
  };
  const account = { id: "buyer" };
  const taxPoint = Date.now() / 1000;
  const amounts: FiscalAmounts = {
    customer: { name: "Example Buyer", address: "2 Test St, Sofia", country: "BG", registration: null, vatId: null },
    taxPoint, taxReason: "standard", currency: "eur", net: 1000, vat: 200, gross: 1200,
    lines: [{ description: "Peak", kind: "services" as const, quantity: 1, start: null, end: null, rate: 20, net: 1000, vat: 200, gross: 1200 }],
  };
  const issue = (target = config, source = "in_sale") => issueInvoice(target, account, "evt_sale", source, amounts);
  return { sqlite, config, account, notices, taxPoint, issue, amounts };
}

test("Bulgarian invoices require an explicit exception for a null customer address and credits inherit it", async t => {
  const { config, account, amounts, taxPoint } = await ledger(t, 4000000001);
  const customer = { ...amounts.customer, address: null };
  const sale = { ...amounts, customer };
  const options = { allowMissing: ["customer.address"] } as const;
  const issue = (input: FiscalAmounts = sale) => issueInvoice(config, account, "payment", "sale-42", input, options);
  await assert.rejects(issueInvoice(config, account, "payment", "sale-42", sale), /Invalid fiscal address/);
  await assert.rejects(issueInvoice(config, account, "payment", "sale-42", sale, { issuedAt: taxPoint }), /Invalid fiscal address/);
  await assert.rejects(issueInvoice(config, account, "payment", "sale-42", sale,
    { allowMissing: [] }), /Invalid fiscal address/);
  const french = { ...config, seller: { ...config.seller, country: "FR" } };
  await assert.rejects(issueInvoice(french, account, "payment", "sale-42", sale, options), /Invalid fiscal address/);
  await assert.rejects(issue({ ...sale, customer: { ...customer, address: " " } }), /Invalid fiscal address/);
  await assert.rejects(issue({ ...sale, customer: { ...customer, name: " " } }), /Invalid fiscal customer/);
  await assert.rejects(issue({ ...sale, customer: { ...customer, country: "" } }), /Invalid fiscal customer/);
  const original = await issue();
  assert.equal(original.number, "4000000001");
  assert.deepEqual(original.customer, customer);
  assert.deepEqual(await issue(), original);
  await assert.rejects(issue(amounts), /replay/);

  const refund = () => issueCredit(config, account, "refund", "sale-42", original,
    { source: "refund-42", amount: 300, reason: "Refund", taxPoint });
  const credit = await refund();
  assert.equal(credit.original?.issuedAt, original.issuedAt);
  assert.deepEqual(credit.customer, customer);
  assert.deepEqual(await refund(), credit);
  for (const doc of [original, credit]) {
    assert.equal("allowMissing" in doc, false);
    assert.ok(await readDocumentPdf(config, account.id, doc.number));
  }
  const csv = await new Response(await salesJournalCsv(config, "2026-09")).text();
  assert.equal(csv.match(/;"Example Buyer";"BG";"";/g)?.length, 2);
});

test("invoice payment dates are presentation data and do not alter the sequence or credits", async t => {
  const { config, account, amounts, taxPoint: now } = await ledger(t, 4000000001);
  const invoiceDates = { paidAt: now - 86400, requestedAt: now - 86400 };
  const sale = { ...amounts, taxPoint: now - 172800 };
  const issue = () => issueInvoice(config, account, "payment", "sale", sale, { invoiceDates });
  const doc = await issue();
  assert.equal(doc.issuedAt, now);
  assert.equal(doc.taxPoint, sale.taxPoint);
  assert.deepEqual(doc.invoiceDates, invoiceDates);
  assert.deepEqual(await issue(), doc);
  const credit = await issueCredit(config, account, "refund", "sale", doc, {
    source: "refund", taxPoint: now, reason: "Refund", amount: sale.gross,
  });
  assert.equal(credit.number, "4000000002");
  assert.equal(credit.invoiceDates, undefined);
});

test("explicit invoice dates preserve chronology and replay the original document", async t => {
  const { config, account, amounts, issue, taxPoint: now } = await ledger(t, 4000000001);
  const issuedAt = Date.UTC(2025, 5, 30, 12) / 1000;
  const sale = { ...amounts, taxPoint: issuedAt - 60, internalNote: "private" };
  const dated = (ref: string, date = issuedAt) =>
    issueInvoice(config, account, "payment_" + ref, ref, sale, { issuedAt: date });

  for (const options of [
    issuedAt, { issuedAt, reference: "sale-42" }, { issuedAt, unexpected: true },
    { issuedAt, allowMissingCustomerAddress: true }, { issuedAt, allowMissing: "customer.address" },
    { issuedAt, allowMissing: ["customer.address", "seller.address"] }, { issuedAt, allowMissing: ["customer.name"] },
  ]) {
    await assert.rejects(async () => issueInvoice(config, account, "payment", "sale-42", sale,
      options as Parameters<typeof issueInvoice>[5]), /Invalid invoice options/);
  }
  for (const date of [0, -1, now + 1, issuedAt + 0.1, NaN, Infinity, issuedAt * 1000])
    await assert.rejects(dated("sale-42", date), /Invalid invoice issue date/);

  const archived: string[] = [];
  config.archive = { async store(number) { archived.push(number); } };
  const first = await dated("sale-42");
  assert.equal(first.number, "4000000001");
  assert.equal(first.taxPoint, sale.taxPoint);
  assert.equal(first.issuedAt, issuedAt);
  assert.equal("historical" in first, false);
  assert.equal("internalNote" in first, false);
  const pdf = await readDocumentPdf(config, account.id, first.number);
  assert.ok(pdf);
  assert.equal((await PDFDocument.load(pdf)).getCreationDate()?.getTime(), issuedAt * 1000);
  assert.equal((await dated("sale-43")).number, "4000000002");
  await assert.rejects(dated("late", issuedAt - 1), /Invoice precedes the last fiscal document/);
  t.mock.timers.tick(60_000);
  const current = await issue();
  assert.equal(current.number, "4000000003");
  assert.equal(current.issuedAt, now + 60);
  assert.deepEqual(await dated("sale-42"), first);
  assert.deepEqual(await issueInvoice(config, account, "evt", "sale-42", sale), first);
  assert.deepEqual(archived, [first.number, "4000000002", current.number]);
  assert.deepEqual(await readDocumentPdf(config, account.id, first.number), pdf);
  await assert.rejects(dated("sale-42", issuedAt + 1), /replay/);
  await assert.rejects(issueInvoice(config, account, "evt", "sale-42", amounts, { issuedAt }), /replay/);
  await assert.rejects(issueInvoice(config, account, "evt", "in_sale", amounts, { issuedAt }), /replay/);
  const journal = await new Response(await salesJournalCsv(config, "2025-06")).text();
  assert.match(journal, /invoice;4000000001/);
  assert.doesNotMatch(journal, /invoice;4000000003/);
  const credit = await issueCredit(config, account, "refund", "sale-42", first,
    { source: "refund-42", amount: sale.gross, reason: "Refund", taxPoint: now });
  assert.equal(credit.issuedAt, now + 60);
  assert.equal(credit.original?.issuedAt, issuedAt);
});

test("issuance requires a migrated ledger before allocating a number", async t => {
  const { sqlite, issue } = await ledger(t, 1);
  sqlite.exec("DROP TRIGGER fiscal_state_create; DROP TABLE fiscal_document_state");
  await assert.rejects(issue(), /fiscal_document_state/);
  assert.equal(sqlite.prepare("SELECT count(*) AS total FROM fiscal_documents").get()?.total, 0);
});

test("SQLite keeps document contents immutable and allows only forward settlement and delivery transitions", async t => {
  const { sqlite, config, account, issue, taxPoint } = await ledger(t, 3000000001);
  await assert.rejects(issue({ ...config, async notify() { throw new Error("Offline"); } }), /Offline/);
  const complete = sqlite.prepare("UPDATE fiscal_document_state SET completed_at=? WHERE number=?");
  const settle = sqlite.prepare("UPDATE fiscal_document_state SET status=? WHERE number=?");
  const number = config.firstNumber;
  const state = sqlite.prepare("SELECT status,completed_at FROM fiscal_document_state WHERE number=?");
  assert.deepEqual({ ...state.get(number) }, { status: null, completed_at: null });
  assert.throws(() => complete.run(0, number), /CHECK/);
  const invoice = await issue();
  assert.equal(state.get(number)?.completed_at, taxPoint);
  complete.run(taxPoint, number);
  assert.throws(() => complete.run(null, number), /transition/);
  assert.throws(() => complete.run(taxPoint + 1, number), /transition/);
  assert.throws(() => settle.run("invalid", number), /CHECK/);
  settle.run("uncollectible", number);
  assert.throws(() => settle.run(null, number), /transition/);
  settle.run("paid", number);
  settle.run("paid", number);
  assert.throws(() => settle.run("void", number), /transition/);
  assert.throws(() => settle.run(null, number), /transition/);

  await issue(config, "in_void");
  settle.run("uncollectible", number + 1);
  settle.run("void", number + 1);
  assert.throws(() => settle.run("paid", number + 1), /transition/);
  await issueCredit(config, account, "refund", "in_sale", invoice, {
    amount: 1200, source: "re_sale", taxPoint, reason: "Refund",
  });
  assert.throws(() => settle.run("paid", number + 2), /transition/);
  assert.throws(() => sqlite.exec("UPDATE fiscal_document_state SET rowid=rowid+5"), /transition/);
  assert.throws(() => sqlite.exec("DELETE FROM fiscal_document_state"), /cannot be deleted/);
  assert.throws(() => sqlite.prepare("INSERT OR REPLACE INTO fiscal_document_state(number) VALUES(?)").run(number), /initial/);
  assert.deepEqual({ ...state.get(number) }, { status: "paid", completed_at: taxPoint });
  assert.throws(() => sqlite.exec("UPDATE fiscal_documents SET event_ref='changed'"), /immutable/);
  assert.throws(() => sqlite.exec("DELETE FROM fiscal_documents"), /immutable/);
});

test("a daily ECB fallback stays fixed on replay and on same-day and later credits", async t => {
  const { config, account, amounts, sqlite } = await ledger(t, 4000000001);
  const taxPoint = Date.parse("2025-09-19T16:30:00Z") / 1000;
  const sale = { ...amounts, currency: "usd", taxPoint };
  const rate = { date: "2025-09-19", currency: "usd", unitsPerEuro: "1.1736", daily: true };
  const download = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/usd.xml");
    return new Response(`<Series FREQ="D" CURRENCY="USD" CURRENCY_DENOM="EUR" EXR_TYPE="SP00" EXR_SUFFIX="A" TIME_FORMAT="P1D">
      <Obs TIME_PERIOD="2025-09-18" OBS_VALUE="1.1818" OBS_STATUS="A" OBS_CONF="F" />
      <Obs TIME_PERIOD="2025-09-19" OBS_VALUE="1.1736" OBS_STATUS="A" OBS_CONF="F" />
    </Series>`);
  });
  const issue = () => issueInvoice(config, account, "payment", "sale", sale, { issuedAt: taxPoint, dailyRateFallback: true });
  const invoice = await issue();
  assert.deepEqual(invoice.euro, { rate, net: 852, vat: 170 });
  assert.deepEqual(await issue(), invoice);
  const refund = (source: string, amount: number, at: number) => issueCredit(config, account, source, "sale", invoice,
    { source, amount, taxPoint: at, reason: "Refund" });
  const partial = await refund("partial", 400, taxPoint + 60);
  const balance = await refund("balance", 800, taxPoint + 3 * 86400);
  assert.deepEqual(partial.euro?.rate, rate);
  assert.deepEqual(balance.euro?.rate, rate);
  for (const field of ["net", "vat"] as const)
    assert.equal(invoice.euro![field] + partial.euro![field] + balance.euro![field], 0);
  const csv = await new Response(await salesJournalCsv(config, "2025-09")).text();
  assert.match(csv, /"USD";10,00;2,00;12,00;open;2025-09-19;1,1736;8,52;1,70;10,22;/);
  assert.equal(sqlite.prepare("SELECT count(*) AS total FROM fiscal_ecb_publications").get()?.total, 0);
  assert.equal(download.mock.callCount(), 1);
});

test("foreign sales freeze one ECB rate and reverse the exact EUR totals across partial credits", async (t) => {
  const { config, account, amounts, taxPoint, issue } = await ledger(t, 3000000001);
  amounts.currency = "usd";
  config.loadEuroRate = async () => { throw new Error("Missing ECB rate"); };
  await assert.rejects(issue(), /Missing ECB/);
  assert.equal(await existingDocument(config, account, "in_sale", "in_sale"), null);
  const rate = { date: "2026-09-14", currency: "usd", unitsPerEuro: "1.2000",
    dayPublishedAt: Date.parse("2026-09-15T13:55:03Z") / 1000 } as const;
  t.mock.timers.tick(2 * 3600 * 1000);
  config.loadEuroRate = async (currency, at) => {
    assert.deepEqual([currency, at], ["usd", taxPoint]);
    return rate;
  };
  const original = await issue();
  assert.equal(original.number, "3000000001");
  assert.deepEqual(original.euro, { rate, net: 833, vat: 167 });
  config.loadEuroRate = async () => { throw new Error("No second conversion"); };
  assert.deepEqual(await issue(), original);
  await assert.rejects(issueInvoice(config, account, "other", "in_sale", { ...amounts, currency: "gbp" }), /replay/);
  await assert.rejects(issueInvoice(config, account, "other", "in_sale", { ...amounts, vat: 0, net: 1200 }), /replay/);
  const totals = { net: original.euro!.net, vat: original.euro!.vat };
  for (let index = 0; index < 3; index++) {
    const credit = await issueCredit(config, account, "refund", "in_sale", original, {
      amount: 400, source: "re_" + index, taxPoint: taxPoint + 86400 * 40, reason: "Refund",
    });
    assert.deepEqual(credit.euro?.rate, rate);
    totals.net += credit.euro!.net;
    totals.vat += credit.euro!.vat;
  }
  assert.deepEqual(totals, { net: 0, vat: 0 });
  const csv = await new Response(await salesJournalCsv(config, "2026-09")).text();
  assert.match(csv, /"USD";10,00;2,00;12,00;open;2026-09-14;1,2000;8,33;1,67;10,00;/);
});

test("a French profile freezes the seller, terms and format, and refuses another issuer on the same series", async (t) => {
  const { config, account, issue, amounts, taxPoint } = await ledger(t, 4000000001, "FR");
  config.seller = { country: "FR", name: "Peak SAS", registration: "000000000", vatId: "FR00000000000",
    address: "1 rue Exemple, 75001 Paris, France" };
  amounts.customer = { name: "Buyer", address: "2 rue Exemple, 69002 Lyon", country: "FR",
    registration: null, vatId: "FR00999999999" };
  await assert.rejects(issue(), /French invoice terms/);
  let requests = 0;
  config.frenchTerms = async () => {
    requests++;
    return {
      legalForm: "SAS", shareCapitalCents: 500000, registryCity: "Paris", vatOnDebits: true,
      customerSiren: "999999999", customerType: "business", dueAt: taxPoint, earlyPaymentDiscount: "Néant",
      latePaymentRate: "12 %", purchaseOrder: "PO-123",
    };
  };
  const doc = await issue();
  assert.equal(doc.number, "4000000001");
  assert.equal(doc.customer.registration, "999999999");
  assert.equal(doc.format?.language, "fr");
  config.format = { language: "fr-en", pageSize: "Letter" };
  assert.deepEqual(await issue(), doc);
  const credit = await issueCredit(config, account, "evt_credit", "in_sale", doc,
    { source: "re_a", amount: 300, taxPoint, reason: "Remboursement" });
  assert.equal(credit.number, "4000000002");
  assert.deepEqual(credit.france, doc.france);
  assert.deepEqual(credit.format, doc.format);
  assert.equal(requests, 1);
  const other = { ...config, seller: { ...config.seller, registration: "111111111", vatId: "FR00111111111" } };
  await assert.rejects(issue(other, "in_other"), /Fiscal series mismatch/);
  await assert.rejects(readDocumentPdf(other, account.id, doc.number), /Fiscal series mismatch/);
  await assert.rejects(salesJournalCsv(other, "2026-09"), /Fiscal series mismatch/);
});

test("a standalone ledger uses its own seller, brand and series and isolates documents by account and mode", async (t) => {
  const { config, account, notices, taxPoint, issue } = await ledger(t, 4000000001);
  const invoice = await issue();
  const refund = () => issueCredit(config, account, "evt_refund", "in_sale", invoice, {
    source: "re_partial", amount: 300, taxPoint, reason: "Partial refund",
  });
  const credit = await refund();
  assert.equal(invoice.number, "4000000001");
  assert.equal(credit.number, "4000000002");
  assert.equal(credit.original?.number, invoice.number);
  assert.equal(credit.vat, -50);
  assert.match(credit.lines[0].description, /Peak/);
  assert.deepEqual(await issue(), invoice);
  assert.deepEqual(await refund(), credit);
  assert.deepEqual(notices, ["buyer/4000000001", "buyer/4000000002"]);
  for (const { number } of [invoice, credit]) {
    const bytes = await readDocumentPdf(config, account.id, number);
    assert.ok(bytes);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(pdf.getAuthor(), config.seller.name);
    assert.equal(pdf.getCreator(), config.brand.name);
    assert.ok(pdf.getTitle()?.includes(number));
  }
  assert.equal(await fiscalInvoiceNumber(config, account.id, "in_sale"), invoice.number);
  const history = await fiscalHistory(config, account.id);
  assert.deepEqual(history?.items.map((item) => item.amount), [-300, 1200]);
  const csv = await salesJournalCsv(config, "2026-09");
  assert.match(await new Response(csv).text(), /test;invoice;4000000001;.*BG000000000.*\r\ntest;credit_note;4000000002;/);
  const live = { ...config, test: false };
  await assert.rejects(issue({ ...live, archive: { async store() {} } }, "other-sale"), /series mismatch/);
  for (const [other, id] of [[live, account.id], [config, "another"]] as const) {
    assert.equal(await readDocumentPdf(other, id, invoice.number), null);
    assert.equal(await fiscalInvoiceNumber(other, id, "in_sale"), null);
    assert.deepEqual((await fiscalHistory(other, id))?.items, []);
  }
  assert.doesNotMatch(await new Response(await salesJournalCsv(live, "2026-09")).text(), /400000000[12]/);
});

test("the last number remains readable and replayable without billing into the next application's series", async (t) => {
  const { config, account, notices, taxPoint, issue } = await ledger(t, 3999999999);
  const invoice = await issue();
  assert.equal(invoice.number, "3999999999");
  await assert.rejects(issue(config, "in_next"), /Fiscal series exhausted/);
  await assert.rejects(issueCredit(config, account, "evt_refund", "in_sale", invoice, {
    source: "re_partial", amount: 300, taxPoint, reason: "Partial refund",
  }), /Fiscal series exhausted/);
  await assert.rejects(issue({ ...config, firstNumber: 4000000000 }, "in_next"), /Fiscal series mismatch/);
  assert.deepEqual(await issue(), invoice);
  assert.deepEqual(notices, ["buyer/3999999999"]);
  assert.ok(await readDocumentPdf(config, account.id, invoice.number));
  assert.deepEqual((await fiscalHistory(config, account.id))?.items.map((item) => item.number), [invoice.number]);
});

test("changing the series on an existing ledger blocks new issues, replays, lookups and exports", async (t) => {
  const { config, account, notices, issue } = await ledger(t, 3000000001);
  const invoice = await issue();
  for (const firstNumber of [3000000002, 4000000001]) {
    const wrong = { ...config, firstNumber };
    const mismatch = /Fiscal series mismatch/;
    await assert.rejects(issue(wrong), mismatch);
    await assert.rejects(issue(wrong, "in_next"), mismatch);
    await assert.rejects(existingDocument(wrong, account, "in_sale", "in_sale"), mismatch);
    await assert.rejects(fiscalHistory(wrong, account.id), mismatch);
    await assert.rejects(fiscalInvoiceNumber(wrong, account.id, "in_sale"), mismatch);
    await assert.rejects(readDocumentPdf(wrong, account.id, invoice.number), mismatch);
    await assert.rejects(salesJournalCsv(wrong, "2026-09"), mismatch);
  }
  assert.equal((await issue(config, "in_next")).number, "3000000002");
  assert.deepEqual(notices, ["buyer/3000000001", "buyer/3000000002"]);
});

test("switching payment providers preserves the ledger and scopes external references", async (t) => {
  const { config, account, issue, taxPoint } = await ledger(t, 4000000001);
  const next = { ...config, provider: "second" };
  const first = await issue();
  assert.equal(await fiscalInvoiceNumber(next, account.id, "in_sale"), null);
  const second = await issue(next);
  assert.equal(first.number, "4000000001");
  assert.equal(second.number, "4000000002");
  assert.equal(await fiscalInvoiceNumber(next, account.id, "in_sale"), second.number);
  assert.deepEqual(await issue(config), first);
  assert.ok(await readDocumentPdf(next, account.id, first.number));
  const refund = { source: "refund", amount: 120, taxPoint, reason: "Refund" };
  await assert.rejects(issueCredit(next, account, "refund-event", "in_sale", first, refund), /origin mismatch/);
  const a = await issueCredit(config, account, "refund-event", "in_sale", first, refund);
  const b = await issueCredit(next, account, "refund-event", "in_sale", second, refund);
  assert.equal(a.original?.number, first.number);
  assert.equal(b.original?.number, second.number);
  const history = await fiscalHistory(next, account.id);
  assert.deepEqual(history?.items.map((entry) => entry.provider), ["second", "first", "second", "first"]);
  const csv = await new Response(await salesJournalCsv(next, "2026-09")).text();
  assert.match(csv, /"first";"in_sale"/);
  assert.match(csv, /"second";"in_sale"/);
  await assert.rejects(issue({ ...config, provider: "" }), /Invalid fiscal provider/);
});

test("issuer-specific labels have one canonical representation and a positive counter", () => {
  for (const invalid of ["../1", "1.2", "0", "VEL-0000", "F--1", "F-2 ", "F-12\n", "Ｆ-１", "-1", "10000000000"]) {
    assert.equal(isInvoiceNumber("FR", invalid), false);
    assert.equal(isInvoiceNumber("BG", invalid), false);
  }
  assert.equal(isInvoiceNumber("BG", "0000000000"), false);
  assert.equal(isInvoiceNumber("BG", "VEL-000012"), false);
  assert.equal(isInvoiceNumber("FR", "2026-12-001"), true);
  assert.equal(invoiceSeries("FR", 1).format(1), "1");
  const series = invoiceSeries("FR", 8, { prefix: "VEL", minDigits: 2 });
  assert.equal(series.format(100), "VEL-100");
  assert.equal(series.parse("VEL-09"), 9);
  for (const alias of ["VEL-9", "VEL-009", "01", "VEL-07", "AVA-09"]) assert.equal(series.parse(alias), null);
  assert.throws(() => invoiceSeries("BG", 1, { prefix: "F" }));
  assert.throws(() => invoiceSeries("BG", 1, { minDigits: 9 }));
  assert.throws(() => invoiceSeries("FR", 0));
  assert.throws(() => invoiceSeries("FR", 1, { prefix: "BAD'" }));
  assert.throws(() => invoiceSeries("FR", 1, { minDigits: 11 }));
});

test("Bulgarian leading zeros survive database references and PDF retrieval", async (t) => {
  const { config, account, issue, taxPoint } = await ledger(t, 1);
  const doc = await issue();
  assert.equal(doc.number, "0000000001");
  const credit = await issueCredit(config, account, "evt_credit", "in_sale", doc,
    { source: "re_a", amount: 300, taxPoint, reason: "Refund" });
  assert.equal(credit.number, "0000000002");
  assert.equal(credit.original?.number, doc.number);
  assert.ok(await readDocumentPdf(config, account.id, doc.number));
  assert.equal(await readDocumentPdf(config, account.id, "1"), null);
});

test("French prefixes persist across issues, credits, history, delivery and VAT breakdowns", async (t) => {
  const { config, account, amounts, issue, taxPoint, notices } = await ledger(t, 9, "FR", { prefix: "VEL", minDigits: 6 });
  config.seller = { country: "FR", name: "Peak SAS", registration: "000000000", vatId: "FR00000000000",
    address: "1 rue Exemple, 75001 Paris, France" };
  amounts.customer = { ...amounts.customer, country: "FR", address: "2 rue Exemple, 69002 Lyon" };
  amounts.lines.push(priceLine({ kind: "goods", description: "Roman", quantity: 1, unitNet: 2000, rate: 5.5 }));
  Object.assign(amounts, invoiceTotals(amounts.lines));
  config.frenchTerms = async () => ({
    legalForm: "SAS", shareCapitalCents: 500000, registryCity: "Paris", vatOnDebits: true,
    customerType: "individual", dueAt: taxPoint, earlyPaymentDiscount: "Néant",
  });
  const doc = await issue();
  assert.equal(doc.number, "VEL-000009");
  assert.equal(await fiscalInvoiceNumber(config, account.id, "in_sale"), doc.number);
  assert.ok(await readDocumentPdf(config, account.id, doc.number));
  assert.equal(await readDocumentPdf(config, account.id, "9"), null);
  await assert.rejects(issue({ ...config, numbering: { prefix: "X" } }), /series mismatch/);
  const credit = await issueCredit(config, account, "evt_credit", "in_sale", doc,
    { source: "re_a", amount: amounts.gross, taxPoint, reason: "Retour" });
  assert.equal(credit.number, "VEL-000010");
  assert.deepEqual(notices, ["buyer/VEL-000009", "buyer/VEL-000010"]);
  assert.equal((await fiscalHistory(config, account.id))?.items[0].originalNumber, doc.number);
  assert.equal((await fiscalHistory(config, account.id, credit.number))?.items[0].number, doc.number);
  assert.equal(await fiscalHistory(config, account.id, "VEL-10"), null);
  const csv = await new Response(await salesJournalCsv(config, "2026-09")).text();
  assert.match(csv, /invoice;VEL-000009;.*;20;"EUR";10,00;2,00;12,00;/);
  assert.match(csv, /invoice;VEL-000009;.*;5,5;"EUR";20,00;1,10;21,10;/);
  assert.match(csv, /credit_note;VEL-000010;.*"VEL-000009";.*;5,5;"EUR";-20,00;-1,10;-21,10;/);
});
