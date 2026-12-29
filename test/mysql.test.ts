import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createConnection, createPool, type Pool, type PoolConnection } from "mysql2/promise";
import type Stripe from "stripe";
import { pdfAssets } from "../assets.mjs";
import {
  euVatQuarterCsv, fiscalHistory, fiscalInvoiceNumber, historicalRates, invoiceTotals, issueCredit, issueInvoice, priceLine,
  readDocumentPdf, salesJournal, settleInvoice, type FiscalAmounts, type FiscalDocument, type Invoicing,
} from "../src/index.js";
import { initializeMysql, mysqlDatabase } from "../src/mysql.js";
import { reconcileFiscalPage } from "../src/stripe/index.js";

const url = process.env.INVOICING_MYSQL_TEST_URL;

test("MySQL and MariaDB keep a consistent ledger under concurrent issuance", { skip: !url }, async (t) => {
  const server = new URL(url!);
  assert.equal(server.protocol, "mysql:");
  server.pathname = "/";
  const admin = await createConnection(server.href);
  t.after(() => admin.end());
  const database = "invoicing_test_" + randomBytes(12).toString("hex");
  await admin.query("CREATE DATABASE " + database + " CHARACTER SET utf8mb4");
  try {
    const pool = createPool({ uri: server.href, database });
    try {
      await exerciseLedger(pool);
    } finally {
      await pool.end();
    }
  } finally {
    await admin.query("DROP DATABASE " + database);
  }
});

function insertCredit(db: Pool | PoolConnection, credit: FiscalDocument, provider = "demo") {
  return db.execute(
    `INSERT INTO fiscal_documents(number,account_id,provider,source,invoice_ref,event_ref,original_number,
      issued_at,tax_point,currency,net,vat,gross,snapshot,pdf,sha256)
     VALUES(?,'buyer',?,'direct','usd','evt_direct',?,?,?,?,?,?,?,?,x'01',REPEAT('a',64))`,
    [credit.number, provider, credit.original!.number, credit.issuedAt, credit.taxPoint, credit.currency,
      credit.net, credit.vat, credit.gross, JSON.stringify(credit)],
  );
}

async function exerciseLedger(pool: Pool) {
  const firstNumber = 3000000001;
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="30"><path d="M0 30L50 0L100 30Z"/></svg>';
  const config: Invoicing = {
    db: mysqlDatabase(pool), provider: "demo", test: true, firstNumber, archive: null,
    brand: { name: "Peak", footer: "Peak · peak.example", ...await pdfAssets(logo, []) },
    seller: { name: "Peak Example Ltd", address: "1 Test St, Sofia", country: "BG", registration: "000000000", vatId: "BG000000000" },
  };
  const account = { id: "buyer" };
  await initializeMysql(pool, config, { stripe: true });
  const otherSeller = { ...config, seller: { ...config.seller, registration: "111111111" } };
  await assert.rejects(fiscalHistory(otherSeller, account.id), /Fiscal series mismatch/);
  const taxPoint = Date.UTC(2026, 8, 15, 12) / 1000;
  const readRelease = async () => `<escb:externalMessage xmlns:escb="http://escb.ecb.int/MarketInformationDissemination">
    <escb:header><escb:releaseType>EuroForeignExchangeReferenceRates</escb:releaseType>
    <escb:publicationDateTime>2026-09-15T15:55:03</escb:publicationDateTime></escb:header>
    <escb:body><escb:content><fx:eurofxref xmlns:fx="http://escb.ecb.int/eurofxref" refcur="EUR" refamt="1">
    <fx:dailyrates id="15 September 2026"><fx:currency code="USD" rate="1.2000"/><fx:currency code="GBP" rate="0.8"/>
    </fx:dailyrates></fx:eurofxref></escb:content></escb:body></escb:externalMessage>`;
  const rates = () => historicalRates(config.db, [taxPoint], { dryRun: false, readRelease });
  assert.deepEqual(await Promise.all([rates(), rates()]), [{ missing: [] }, { missing: [] }]);
  assert.deepEqual(await historicalRates(config.db, [taxPoint], { dryRun: true }), { missing: [] });
  const lines = [priceLine({ kind: "services", description: "Peak", quantity: 1, unitNet: 1000, rate: 20 })];
  const amounts: FiscalAmounts = {
    customer: { name: "Example Buyer", address: "2 rue Exemple, Lyon", country: "FR", registration: null, vatId: null },
    taxPoint, taxReason: "standard", euConsumerVat: { scheme: "small_seller", country: "BG" },
    currency: "eur", lines, ...invoiceTotals(lines),
  };
  const issuedAt = Math.floor(Date.now() / 1000) - 86400;
  const saleAmounts = { ...amounts, customer: { ...amounts.customer, address: null } };
  const options = { issuedAt, allowMissing: ["customer.address"] } as const;
  const issue = (ref: string) => issueInvoice(config, account, "evt_" + ref, ref, saleAmounts, options);
  const [sale, replay, other] = await Promise.all([issue("sale"), issue("sale"), issue("other")]);
  assert.deepEqual(replay, sale);
  assert.equal(sale.issuedAt, issuedAt);
  assert.equal(sale.customer.address, null);
  assert.equal("allowMissing" in sale, false);
  assert.equal(other.issuedAt, issuedAt);
  await assert.rejects(issueInvoice(config, account, "evt_old", "old", amounts, { issuedAt: issuedAt - 1 }),
    /Invoice precedes the last fiscal document/);
  assert.deepEqual([sale.number, other.number].sort(), ["3000000001", "3000000002"]);
  assert.equal(await fiscalInvoiceNumber(config, account.id, "sale"), sale.number);
  await settleInvoice(config, account.id, "sale", "paid");
  await assert.rejects(settleInvoice(config, account.id, "sale", "void"), /Conflicting invoice settlement/);
  await assert.rejects(issueInvoice({ ...config, test: false, archive: { async store() {} } },
    account, "live", "live", amounts), /Fiscal series mismatch/);

  const refund = (source: string, amount: number) => issueCredit(config, account, "evt_" + source, "sale", sale, {
    source, amount, taxPoint, reason: "Refund",
  });
  const partial = await refund("partial", 300);
  assert.deepEqual(await refund("partial", 300), partial);
  await assert.rejects(refund("excess", 901), /Invalid fiscal credit/);
  const balance = await refund("balance", 900);
  assert.equal(balance.number, "3000000004");
  assert.equal(balance.customer.address, null);
  assert.equal(partial.original?.issuedAt, sale.issuedAt);
  assert.equal(partial.vat + balance.vat, -sale.vat);
  await assert.rejects(refund("extra", 1), /Invalid fiscal credit/);
  await assert.rejects(pool.execute("UPDATE fiscal_documents SET event_ref='changed' WHERE number=?", [sale.number]), /immutable/);
  await assert.rejects(pool.execute("DELETE FROM fiscal_documents WHERE number=?", [balance.number]), /immutable/);
  const transition = /Invalid fiscal document transition/;
  const change = (number: string, assignment: string) =>
    pool.execute("UPDATE fiscal_document_state SET " + assignment + " WHERE number=?", [number]);
  await assert.rejects(change(sale.number, "status=NULL"), transition);
  await assert.rejects(change(sale.number, "status='void'"), transition);
  await assert.rejects(change(balance.number, "status='paid'"), transition);
  await assert.rejects(change(sale.number, "completed_at=NULL"), transition);
  await assert.rejects(change(sale.number, "completed_at=completed_at+1"), transition);
  await assert.rejects(pool.execute("DELETE FROM fiscal_document_state WHERE number=?", [sale.number]), /cannot be deleted/);

  const pdf = await readDocumentPdf(config, account.id, sale.number);
  assert.ok(pdf);
  assert.equal(Buffer.from(pdf).toString("ascii", 0, 5), "%PDF-");
  assert.equal(await readDocumentPdf(config, "another", sale.number), null);
  await assert.rejects(readDocumentPdf(otherSeller, account.id, sale.number), /Fiscal series mismatch/);
  const history = await fiscalHistory(config, account.id);
  assert.deepEqual(history?.items.map(item => item.amount), [-900, -300, 1200, 1200]);
  assert.equal(history?.items.find(item => item.number === sale.number)?.status, "paid");
  const journal = await salesJournal(config, 0, balance.issuedAt + 1);
  assert.deepEqual([journal.invoices, journal.credits, journal.open, journal.net, journal.vat], [2, 2, 1, 1000, 200]);
  const csv = await new Response(journal.csv()).text();
  assert.match(csv, /"EUR";10,00;2,00;12,00;paid;/);
  assert.equal(csv.match(/;"Example Buyer";"FR";"";/g)?.length, 4);

  const rate = { date: "2026-09-14", currency: "usd", unitsPerEuro: "1.2000",
    dayPublishedAt: Date.parse("2026-09-15T13:55:03Z") / 1000 } as const;
  config.loadEuroRate = async () => rate;
  const usd = await issueInvoice(config, account, "evt_usd", "usd", { ...amounts, currency: "usd" });
  assert.deepEqual(usd.euro, { rate, net: 833, vat: 167 });
  config.loadEuroRate = async () => assert.fail("Credits must reuse the original exchange rate");
  const refundHalf = (source: string) => issueCredit(config, account, "evt_" + source, "usd", usd, {
    source, amount: 600, taxPoint: Date.UTC(2026, 9, 15, 12) / 1000, reason: "Refund",
  });
  const first = await refundHalf("usd_partial");
  assert.ok(first.euro);
  const next = { ...first, number: String(Number(first.number) + 1) };
  const wrongRate = { ...first.euro, rate: { ...rate, unitsPerEuro: "1.3000" } };
  const invalid = /Invalid fiscal credit/;
  await assert.rejects(insertCredit(pool, next, "other"), invalid);
  await assert.rejects(insertCredit(pool, { ...next, euro: wrongRate }), invalid);
  await assert.rejects(insertCredit(pool, { ...next, net: -501, vat: -99 }), invalid);
  await assert.rejects(insertCredit(pool, { ...next, net: -499, vat: -101 }), invalid);

  const concurrent = await pool.getConnection();
  try {
    await concurrent.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await concurrent.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    const last = await refundHalf("usd_balance");
    assert.ok(last.euro);
    for (const field of ["net", "vat"] as const)
      assert.equal(usd.euro[field] + first.euro[field] + last.euro[field], 0);
    const extra = { ...last, number: String(Number(last.number) + 1) };
    await assert.rejects(insertCredit(concurrent, extra), invalid);
  } finally {
    await concurrent.rollback();
    concurrent.release();
  }

  async function vatRows(quarter: string) {
    const stream = await euVatQuarterCsv(config, quarter);
    return (await new Response(stream).text()).trim().split("\r\n").slice(1);
  }
  assert.deepEqual(await vatRows("2026-Q3"), [
    "test;2026-Q3;credit_note;2026-Q3;small_seller;FR;BG;20;EUR;-10,00;-2,00;-12,00",
    "test;2026-Q3;invoice;;small_seller;FR;BG;20;EUR;28,33;5,67;34,00",
  ]);
  assert.deepEqual(await vatRows("2026-Q4"), [
    "test;2026-Q4;credit_note;2026-Q3;small_seller;FR;BG;20;EUR;-8,33;-1,67;-10,00",
  ]);
  await settleInvoice(config, account.id, "other", "uncollectible");
  await assert.rejects(change(other.number, "status=NULL"), transition);
  await settleInvoice(config, account.id, "other", "void");
  await assert.rejects(change(other.number, "status='paid'"), transition);

  const stripe = { ...config, provider: "stripe" as const, acceptsPrices: async () => true };
  await issueInvoice(stripe, account, "evt_paid", "in_paid", amounts);
  await settleInvoice(stripe, account.id, "in_paid", "paid");
  await pool.query("UPDATE stripe_fiscal_scans SET since=0,through=0 WHERE stream='invoices'");
  const data = ["in_new", "in_paid", "in_old"].map(id => ({
    object: "invoice", id, total: 1200, status: "paid", customer: "cus_1",
    parent: { subscription_details: { subscription: "sub_1" } },
  }));
  const client = { invoices: { list: async () => ({ has_more: true, data }) } } as unknown as Stripe;
  const pending: string[] = [];
  await reconcileFiscalPage(stripe, () => client, async (_, missing) => {
    pending.push(...missing.map(item => item.id));
  });
  assert.deepEqual(pending, ["in_old", "in_new"]);
  const cursor = await config.db.prepare("SELECT `cursor` FROM stripe_fiscal_scans WHERE stream='invoices'")
    .bind().first<string>("cursor");
  assert.equal(cursor, "in_old");
}
