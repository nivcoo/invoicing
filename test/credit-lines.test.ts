import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { pdfAssets } from "../assets.mjs";
import { invoiceSchema } from "../schema.mjs";
import { creditAmounts, issueCredit, issueInvoice, type Adjustment, type FiscalAmounts, type Invoicing } from "../src/index.js";
import { sqliteDatabase } from "../src/sqlite.js";

const taxPoint = 1796000000;
const mixed: FiscalAmounts = {
  currency: "eur", taxReason: "standard", taxPoint, mentions: ["Order 47"],
  net: 2001, vat: 290, gross: 2291,
  customer: { name: "Buyer", country: "BG", address: "2 Test St, Sofia", vatId: null, registration: null },
  lines: [
    { description: "Notebooks", kind: "goods", quantity: 3, unit: "pc", start: null, end: null,
      net: 1001, vat: 200, gross: 1201, discountNet: 100, rate: 20 },
    { description: "Lodging", kind: "services", quantity: 2, unit: "night", start: taxPoint, end: taxPoint + 172800,
      net: 1000, vat: 90, gross: 1090, rate: 9, taxBasis: "Reduced rate" },
  ],
};

async function ledger(t: TestContext, amounts = mixed) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(await invoiceSchema(3000000001));
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><path d="M1 1L4 8L4 1Z"/></svg>';
  const config: Invoicing = {
    db: sqliteDatabase(sqlite), provider: "store", firstNumber: 3000000001, test: true, archive: null,
    brand: { ...await pdfAssets(logo, ["en"]), name: "Example", footer: "example.test" },
    seller: { name: "Example", country: "BG", address: "1 Test St, Sofia", vatId: "BG000000000", registration: "000000000" },
    async notify() {},
  };
  const account = { id: "buyer", owner_user_id: "owner" };
  const doc = await issueInvoice(config, account, "sale", "order", amounts);
  const credit = (source: string, amount: number, allocations?: Adjustment["allocations"]) =>
    issueCredit(config, account, source, "order", doc, { source, amount, taxPoint, reason: "Correction", allocations });
  return { doc, credit };
}

test("mixed-rate returns preserve original units, discounts and per-line rounding through the final balance", async (t) => {
  const { doc, credit } = await ledger(t);
  const allocations = [{ line: 1, amount: 545, quantity: 1 }, { line: 0, amount: 400, quantity: 1 }];
  const first = await credit("first", 945, allocations);
  assert.deepEqual(first.mentions, mixed.mentions);
  assert.deepEqual(first.lines, [
    { ...mixed.lines[0], originalLine: 0, quantity: 1, returnedQuantity: 1, discountNet: -33, net: -333, vat: -67, gross: -400 },
    { ...mixed.lines[1], originalLine: 1, quantity: 1, returnedQuantity: 1, net: -500, vat: -45, gross: -545 },
  ]);
  assert.deepEqual(await credit("first", 945, allocations.toReversed()), first);
  await assert.rejects(credit("first", 945, [{ line: 0, amount: 400 }, { line: 1, amount: 545 }]), /replay mismatch/);
  await assert.rejects(credit("first", 945, [{ line: 0, amount: 945 }]), /replay mismatch/);
  await assert.rejects(credit("excess", 546, [{ line: 1, amount: 546 }]), /allocation/);
  const second = await credit("second", 401, [{ line: 0, quantity: 1, amount: 401 }]);
  assert.equal(second.lines[0].discountNet, -34);
  const last = await credit("last", 945);
  assert.equal(last.number, "3000000004");
  assert.deepEqual(last.lines.map((line) => [line.originalLine, line.quantity, line.vat]), [[0, 1, -66], [1, 1, -45]]);
  for (const [index, original] of doc.lines.entries()) {
    const credits = [first, second, last].flatMap((note) => note.lines.filter((line) => line.originalLine === index));
    for (const field of ["gross", "vat", "net", "discountNet"] as const)
      assert.equal(credits.reduce((sum, line) => sum + (line[field] ?? 0), original[field] ?? 0), 0);
    assert.equal(credits.reduce((sum, line) => sum + line.returnedQuantity!, 0), original.quantity);
  }
  await assert.rejects(credit("excess", 1), /Invalid fiscal credit/);
});

test("allocations must be unambiguous and sum to the credit, with consistent quantities and prices", async (t) => {
  const { doc } = await ledger(t);
  assert.throws(() => creditAmounts(doc, 0, 400, taxPoint), /allocations required/);
  for (const allocations of [
    [], [{ line: 0, amount: 200 }, { line: 0, amount: 200 }], [{ line: -1, amount: 400 }],
    [{ line: 2, amount: 400 }], [{ line: 0, amount: 399 }], [{ line: 1, amount: 400, quantity: 1 }],
    [{ line: 0, amount: 0 }, { line: 1, amount: 400 }], [{ line: 0, amount: 400, quantity: 3 }],
    [{ line: 0, amount: 400, quantity: 0 }], [{ line: 0, amount: 400, quantity: 0.5 }],
    [{ line: 0, amount: 400, quantity: 4 }], [{ line: 0, amount: 400.5 }],
  ]) assert.throws(() => creditAmounts(doc, 0, 400, taxPoint, { allocations }), /Invalid fiscal credit/);
  assert.throws(() => creditAmounts(doc, 400, 1891, taxPoint), /history/);
  const exempt = {
    ...doc, taxReason: "exempt" as const, taxBasis: "Exemption", gross: doc.net, vat: 0,
    lines: doc.lines.map((line) => ({ ...line, rate: 0, vat: 0, gross: line.net })),
  };
  assert.equal(creditAmounts(exempt, 0, exempt.gross, taxPoint).taxBasis, exempt.taxBasis);
});

test("the final credit omits a returned line and preserves all units after a price-only adjustment", async (t) => {
  const { credit } = await ledger(t);
  const service = await credit("return", 1090, [{ line: 1, amount: 1090 }]);
  assert.equal(service.lines[0].returnedQuantity, 2);
  const price = await credit("price", 300, [{ line: 0, amount: 300 }]);
  assert.equal(price.lines[0].returnedQuantity, undefined);
  await assert.rejects(credit("again", 1, [{ line: 1, amount: 1 }]), /allocation/);
  const last = await credit("last", 901);
  assert.deepEqual(last.lines, [{
    ...mixed.lines[0], originalLine: 0, returnedQuantity: 3, discountNet: -75, net: -751, vat: -150, gross: -901,
  }]);
});

test("unallocated signed prorations keep the invoice-wide adjustment separate until full reversal", async (t) => {
  const item = { kind: "services" as const, start: taxPoint, end: taxPoint + 100, rate: 20, quantity: 1 };
  const { credit } = await ledger(t, {
    ...mixed, gross: 600, net: 500, vat: 100,
    lines: [
      { ...item, description: "Unused time", net: -252, vat: -50, gross: -302 },
      { ...item, description: "New plan", net: 752, vat: 150, gross: 902 },
    ],
  });
  const first = await credit("one", 94);
  assert.equal(first.lines[0].originalLine, undefined);
  assert.doesNotMatch(first.lines[0].description, /subscription|Unused time|New plan/i);
  await assert.rejects(credit("conflict", 200, [{ line: 1, amount: 200 }]), /allocations/);
  const second = await credit("two", 94);
  const last = await credit("last", 412);
  assert.deepEqual(last.lines.map((line) => [line.originalLine, line.gross, line.vat]),
    [[0, 302, 50], [1, -902, -150], [undefined, 188, 32]]);
  assert.equal(first.vat + second.vat + last.vat, -100);
});

test("two simultaneous price reductions cannot exceed a single line even if the invoice total allows both", async (t) => {
  const { credit } = await ledger(t);
  const attempts = await Promise.allSettled(["first", "second"].map((id) => credit(id, 800, [{ line: 0, amount: 800 }])));
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  const failed = attempts.find((result) => result.status === "rejected");
  assert.match(failed?.reason.message, /Invalid fiscal credit allocation/);
  const final = await credit("final", 1491);
  assert.equal(final.number, "3000000003");
  assert.deepEqual(final.lines.map((line) => [line.originalLine, line.quantity, line.gross]), [[0, 3, -401], [1, 2, -1090]]);
});
