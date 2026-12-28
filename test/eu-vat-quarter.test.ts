import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { invoiceSchema } from "../schema.mjs";
import type { Invoicing } from "../src/config.js";
import { euVatQuarterCsv } from "../src/journal.js";
import { invoiceTotals, priceLine } from "../src/pricing.js";
import { sqliteDatabase } from "../src/sqlite.js";

const header = "environment;quarter;type;original_quarter;scheme;customer_country;vat_country;vat_rate_percent;currency;net;vat;gross";
const january = Date.parse("2025-12-31T22:00:00Z") / 1000;
const april = Date.parse("2026-03-31T21:00:00Z") / 1000;
const july = Date.parse("2026-06-30T21:00:00Z") / 1000;
const issuedAt = Date.parse("2026-07-10T12:00:00Z") / 1000;

async function ledger(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const firstNumber = 3000000001;
  sqlite.exec(await invoiceSchema(firstNumber));
  const config: Invoicing = {
    db: sqliteDatabase(sqlite), provider: "demo", test: true, firstNumber, archive: null,
    brand: { name: "Example", wordmark: "", fonts: [], footer: "Example" },
    seller: { name: "Example", address: "Sofia", country: "BG", registration: "000000000", vatId: "BG000000000" },
    async notify() { assert.fail("reporting cannot send notifications"); },
  };
  let next = firstNumber;
  function record(taxPoint: number, options: {
    country?: string;
    scheme?: "small_seller" | "oss" | null;
    status?: "paid" | "void" | "uncollectible";
    items?: [number, number][];
    original?: number;
    test?: boolean;
    usd?: boolean;
  } = {}) {
    const { country = "FR", scheme = "small_seller", status, items = [[1000, 20]], original, test = true } = options;
    const number = next++;
    const lines = items.map(([unitNet, rate]) => {
      const item = priceLine({ kind: "services", description: "Private project", quantity: 1, unitNet, rate });
      return original ? { ...item, net: -item.net, vat: -item.vat, gross: -item.gross } : item;
    });
    const { net, vat, gross } = invoiceTotals(lines);
    const snapshot = {
      test, number: String(number), issuedAt, taxPoint, net, vat, gross, currency: options.usd ? "usd" : "eur", taxReason: "standard",
      euro: options.usd ? {
        rate: { date: "2026-01-02", currency: "usd", unitsPerEuro: "1.2500" },
        net: Math.round(net / 1.25), vat: Math.round(vat / 1.25),
      } : undefined,
      seller: config.seller, lines, customer: { country, name: "Private buyer", address: "Private address" },
      euConsumerVat: scheme ? { scheme, country: scheme === "small_seller" ? "BG" : country } : undefined,
      original: original ? { number: String(original), issuedAt, reason: "Private reason" } : null,
    };
    sqlite.prepare(
      `INSERT INTO fiscal_documents(number,account_id,provider,source,invoice_ref,event_ref,original_number,
        issued_at,tax_point,currency,net,vat,gross,snapshot,pdf,sha256)
       VALUES(?,'buyer','demo',?,?,'event',?,?,?,?,?,?,?,?,x'01',?)`,
    ).run(number, (original ? "re_" : "in_") + number, "in_" + (original ?? number), original ?? null,
      issuedAt, taxPoint, snapshot.currency, net, vat, gross, JSON.stringify(snapshot), "a".repeat(64));
    if (status) sqlite.prepare("UPDATE fiscal_document_state SET status=? WHERE number=?").run(status, number);
    return number;
  }
  return { config, record };
}

async function rows(config: Invoicing, quarter = "2026-Q2") {
  const stream = await euVatQuarterCsv(config, quarter);
  assert.ok(stream instanceof ReadableStream);
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  assert.deepEqual(bytes.slice(0, 3), new Uint8Array([239, 187, 191]));
  const lines = new TextDecoder().decode(bytes).split("\r\n");
  assert.equal(lines.shift(), header);
  assert.equal(lines.pop(), "");
  return lines;
}

test("EU VAT requires a calendar quarter and the configured fiscal series", async (t) => {
  const { config, record } = await ledger(t);
  for (const invalid of ["", "2026-Q0", "2026-Q5", "2026-02", "2026-Q2\n", "2026-q2", "26-Q2", "2026-Q02"])
    assert.equal(await euVatQuarterCsv(config, invalid), null);
  assert.deepEqual(await rows(config), []);
  record(april);
  await assert.rejects(euVatQuarterCsv({ ...config, firstNumber: config.firstNumber + 1 }, "2026-Q2"), /series mismatch/);
});

test("EU VAT rejects malformed country fields instead of copying arbitrary text into the CSV", async (t) => {
  const { config, record } = await ledger(t);
  record(april, { country: "FR;private" });
  await assert.rejects(euVatQuarterCsv(config, "2026-Q2"), /Invalid EU VAT group/);
});

test("EU VAT uses Sofia tax points, signed cents and separate buyer and VAT countries without identifying data", async (t) => {
  const { config, record } = await ledger(t);
  record(april - 1);
  record(april, { status: "paid", items: [[1000, 20], [3, 20], [3, 20]] });
  record(july - 1, { status: "uncollectible" });
  record(july);
  record(april, { country: "DE" });
  record(april, { scheme: "oss", items: [[1000, 20], [1000, 5.5]] });
  record(april, { scheme: null, country: "BG" });
  const unrelated = record(april, { scheme: null, country: "DE" });
  record(july - 1, { original: unrelated, scheme: null, country: "DE" });
  record(april, { test: false });
  const voided = record(april, { status: "void" });
  record(april, { original: voided });
  assert.deepEqual(await rows(config), [
    "test;2026-Q2;invoice;;oss;FR;FR;20;EUR;10,00;2,00;12,00",
    "test;2026-Q2;invoice;;oss;FR;FR;5,5;EUR;10,00;0,55;10,55",
    "test;2026-Q2;invoice;;small_seller;DE;BG;20;EUR;10,00;2,00;12,00",
    "test;2026-Q2;invoice;;small_seller;FR;BG;20;EUR;20,06;4,02;24,08",
  ]);
  assert.deepEqual(await rows({ ...config, test: false }), [
    "live;2026-Q2;invoice;;small_seller;FR;BG;20;EUR;10,00;2,00;12,00",
  ]);
});

test("domestic VAT uses the frozen sale rate while OSS converts at the original quarter end", async (t) => {
  const { config, record } = await ledger(t);
  const sale = record(april - 1, { usd: true, scheme: "oss" });
  record(april, { usd: true, scheme: "oss", original: sale });
  record(april, { usd: true, scheme: "oss" });
  record(april, { scheme: "oss" });
  record(april, { usd: true, items: [[500, 20], [500, 20]] });
  record(april, { usd: true, scheme: "oss", country: "PL" });
  const dates: string[] = [];
  config.loadQuarterRate = async (currency, date) => {
    assert.equal(currency, "usd");
    dates.push(date);
    return { date, currency: "usd", unitsPerEuro: date === "2026-03-31" ? "1.0000" : "1.2000" };
  };
  assert.deepEqual(await rows(config), [
    "test;2026-Q2;credit_note;2026-Q1;oss;FR;FR;20;EUR;-10,00;-2,00;-12,00",
    "test;2026-Q2;invoice;;oss;FR;FR;20;EUR;18,33;3,67;22,00",
    "test;2026-Q2;invoice;;oss;PL;PL;20;EUR;8,33;1,67;10,00",
    "test;2026-Q2;invoice;;small_seller;FR;BG;20;EUR;8,00;1,60;9,60",
  ]);
  assert.deepEqual(dates.sort(), ["2026-03-31", "2026-06-30"]);
  config.loadQuarterRate = async () => { throw new Error("Missing ECB rate"); };
  await assert.rejects(rows(config), /Missing ECB rate/);
});

test("partial OSS credits in separate quarters reverse the original EUR rounding exactly", async (t) => {
  const { config, record } = await ledger(t);
  const sale = { usd: true, scheme: "oss" } as const;
  const original = record(april - 1, { ...sale, items: [[500, 20]] });
  record(april, { ...sale, original, items: [[250, 20]] });
  record(july, { ...sale, original, items: [[250, 20]] });
  config.loadQuarterRate = async (_, date) => {
    assert.equal(date, "2026-03-31");
    return { date, currency: "usd", unitsPerEuro: "1.2000" };
  };
  assert.deepEqual(await rows(config, "2026-Q1"), ["test;2026-Q1;invoice;;oss;FR;FR;20;EUR;4,17;0,83;5,00"]);
  assert.deepEqual(await rows(config, "2026-Q2"), ["test;2026-Q2;credit_note;2026-Q1;oss;FR;FR;20;EUR;-2,08;-0,42;-2,50"]);
  assert.deepEqual(await rows(config, "2026-Q3"), ["test;2026-Q3;credit_note;2026-Q1;oss;FR;FR;20;EUR;-2,09;-0,41;-2,50"]);
  assert.deepEqual(await rows(config, "2026-Q4"), []);
});

test("credits group by the original Sofia quarter and regime, with no second count of the sale", async (t) => {
  const { config, record } = await ledger(t);
  const december = record(january - 1);
  const first = record(january);
  const second = record(april - 1);
  const current = record(april, { scheme: "oss", items: [[1000, 20], [1000, 5.5]] });
  record(april, { original: december });
  record(april, { original: first, items: [[250, 20]] });
  record(april, { original: first, items: [[750, 20]] });
  record(july - 1, { original: second });
  record(july - 1, { original: current, scheme: "oss", items: [[1000, 5.5]] });
  record(july, { original: current, scheme: "oss" });
  assert.deepEqual(await rows(config, "2026-Q1"), [
    "test;2026-Q1;invoice;;small_seller;FR;BG;20;EUR;20,00;4,00;24,00",
  ]);
  assert.deepEqual(await rows(config), [
    "test;2026-Q2;credit_note;2025-Q4;small_seller;FR;BG;20;EUR;-10,00;-2,00;-12,00",
    "test;2026-Q2;credit_note;2026-Q1;small_seller;FR;BG;20;EUR;-20,00;-4,00;-24,00",
    "test;2026-Q2;credit_note;2026-Q2;oss;FR;FR;5,5;EUR;-10,00;-0,55;-10,55",
    "test;2026-Q2;invoice;;oss;FR;FR;20;EUR;10,00;2,00;12,00",
    "test;2026-Q2;invoice;;oss;FR;FR;5,5;EUR;10,00;0,55;10,55",
  ]);
  assert.deepEqual(await rows(config, "2026-Q3"), [
    "test;2026-Q3;credit_note;2026-Q2;oss;FR;FR;20;EUR;-10,00;-2,00;-12,00",
  ]);
});
