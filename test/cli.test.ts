import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { pdfAssets } from "../assets.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const config = {
  test: true, firstNumber: 1, provider: "shop", language: "fr",
  seller: { name: "Example", address: "1 Test St, Sofia", country: "BG", registration: "000000000", vatId: "BG000000000" },
  brand: {
    name: "Example", footer: "Example",
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="32"><circle cx="16" cy="16" r="15"/></svg>',
  },
};
const accountId = "buyer";
const invoiceRef = "order-1";
const taxPoint = Math.floor(Date.now() / 1000);
const line = { kind: "services", description: "Setup", quantity: 1, rate: 20, unitNet: 1000 };
const invoice = {
  config, accountId, invoiceRef, eventRef: "payment-1", taxPoint, currency: "eur", taxReason: "standard",
  customer: { name: "Buyer", address: "2 Test St, Sofia", country: "BG" },
  lines: [line], totals: { net: 1000, vat: 200, gross: 1200 },
};

function run(url: string, command: string, request: unknown, success = true) {
  const result = spawnSync(process.execPath, [cli, command], {
    input: typeof request === "string" ? request : JSON.stringify(request),
    env: { ...process.env, INVOICING_DATABASE_URL: url }, encoding: "utf8", maxBuffer: 3_000_000,
  });
  assert.ifError(result.error);
  if (!success) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    const { error } = JSON.parse(result.stderr);
    assert.equal(typeof error, "string");
    assert.doesNotMatch(result.stderr, /secret|password|Buyer|\bat .*\.js/i);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function ledger(t: TestContext, settings: object = config) {
  const directory = mkdtempSync(join(tmpdir(), "invoicing-cli-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const url = pathToFileURL(join(directory, "ledger.sqlite")).href;
  assert.deepEqual(run(url, "init", { config: settings }), { ok: true });
  return run.bind(null, url);
}

test("payment receipts render without a database using the selected brand and payment date", async () => {
  const { wordmark } = await pdfAssets(config.brand.svg, []);
  const brands = {
    shop: { ...config.brand, language: "fr" },
    store: { name: "Online store", footer: "Online store", language: "en", png: wordmark },
  };
  const payment = {
    config: { test: false, seller: config.seller, brands }, number: "R-42", brand: "shop", paidAt: 1738071000,
    gross: 1200, currency: "eur", provider: "card", description: "Abonnement", paymentReference: "payment-42",
  };
  for (const [brand, title] of [["shop", "Reçu de paiement"], ["store", "Payment receipt"]]) {
    const { base64 } = run("", "receipt", { ...payment, brand });
    const pdf = await PDFDocument.load(base64, { updateMetadata: false });
    assert.equal(pdf.getPageCount(), 1);
    assert.equal(pdf.getTitle(), title + " R-42");
    assert.equal(pdf.getAuthor(), config.seller.name);
    assert.equal(pdf.getCreationDate()?.getTime(), payment.paidAt * 1000);
  }
  for (const invalid of [{ gross: 0 }, { gross: 1.5 }, { currency: "jpy" }, { number: "../unsafe" },
    { paidAt: 0 }, { paidAt: taxPoint + 3600 }, { brand: "unknown" }, { paymentReference: "" }, { vat: 7 }])
    run("", "receipt", { ...payment, ...invalid }, false);
});

test("batch processes one document at a time and stops on a sanitized error", t => {
  const directory = mkdtempSync(join(tmpdir(), "invoicing-batch-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const url = join(directory, "ledger.sqlite");
  run(url, "init", { config });
  const other = { ...config, brand: { ...config.brand, svg: config.brand.svg.replace('r="15"', 'r="9"') } };
  const input = [
    { command: "invoice", input: invoice },
    { command: "invoice", input: { ...invoice, config: other, eventRef: "payment-2", invoiceRef: "order-2" } },
    { command: "history", input: { config, accountId: "secret" } },
    { command: "invoice", input: { ...invoice, eventRef: "payment-3", invoiceRef: "order-3" } },
  ].map(request => JSON.stringify(request)).join("\n") + "\n";
  const result = spawnSync(process.execPath, [cli, "batch"], {
    input, env: { ...process.env, INVOICING_DATABASE_URL: url }, encoding: "utf8", timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const responses = result.stdout.trimEnd().split("\n").map(line => JSON.parse(line));
  assert.equal(responses.length, 3);
  assert.deepEqual(responses[0].result, run(url, "invoice", invoice));
  assert.notEqual(responses[0].result.brand.logoSha256, responses[1].result.brand.logoSha256);
  assert.deepEqual(responses[2], { error: "Invalid batch command" });
  assert.equal(run(url, "history", { config, accountId }).items.length, 2);
});

test("render-invoice preserves the original, verifies its identity and only accepts presentation dates", async t => {
  const call = ledger(t);
  const paidAt = taxPoint - 2 * 86400;
  const invoiceDates = { paidAt, transactionOnly: true };
  const sale = call("invoice", { ...invoice, taxPoint: paidAt });
  const request = { config, accountId, invoiceRef, number: sale.number, invoiceDates };
  const original = call("pdf", { config, accountId, number: sale.number });
  const { base64 } = call("render-invoice", request);
  const pdf = await PDFDocument.load(base64, { updateMetadata: false });
  assert.equal(pdf.getCreationDate()?.getTime(), sale.issuedAt * 1000);
  assert.notEqual(base64, original.base64);
  assert.deepEqual(call("pdf", { config, accountId, invoiceRef }), original);
  assert.deepEqual(call("invoice", { ...invoice, taxPoint: paidAt }), sale);
  const otherLogo = { ...config.brand, svg: config.brand.svg.replace('r="15"', 'r="9"') };
  for (const invalid of [{ accountId: "other" }, { invoiceRef: "missing" }, { number: "1" }, { snapshot: sale },
    { invoiceDates: { ...invoiceDates, requestedAt: paidAt } }, { invoiceDates: { ...invoiceDates, transactionOnly: "yes" } },
    { invoiceDates: { ...invoiceDates, issuedAt: paidAt } }, { invoiceDates: { paidAt: taxPoint + 86400 } },
    { config: { ...config, brand: otherLogo } }])
    call("render-invoice", { ...request, ...invalid }, false);
  const next = call("invoice", { ...invoice, invoiceRef: "order-2", eventRef: "payment-2", invoiceDates });
  assert.equal(next.number, "0000000002");
  assert.deepEqual(next.invoiceDates, invoiceDates);
});

test("a French invoice, its copy and an imported credit support multilingual customer details", async t => {
  const call = ledger(t);
  const paidAt = taxPoint - 2 * 86400;
  const invoiceDates = { paidAt, transactionOnly: true };
  const sale = call("invoice", {
    ...invoice, taxPoint: paidAt, invoiceDates, status: "paid", taxReason: "outside_eu",
    customer: { name: "Олексій Коваль", address: "宮城県仙台市青葉区 1", country: "JP" },
    lines: [{ ...line, rate: 0, unitNet: 300 }], totals: { net: 300, vat: 0, gross: 300 },
  });
  const request = { config, accountId, invoiceRef, number: sale.number, invoiceDates };
  const copy = await PDFDocument.load(call("render-invoice", request).base64);
  assert.ok(copy.getTitle()?.includes("Facture"));
  const refund = {
    config, accountId, invoiceRef, eventRef: "refund-1", source: "refund-1", taxPoint: paidAt + 86400,
    amount: 300, reason: "Remboursement", transactionOnly: true,
  };
  call("credit", { ...refund, transactionOnly: "yes" }, false);
  const credit = call("credit", refund);
  assert.equal(credit.original.transactionOnly, true);
  assert.equal(credit.original.transactionAt, paidAt);
  assert.equal(credit.original.issuedAt, sale.issuedAt);
  assert.equal(credit.taxPoint, refund.taxPoint);
  assert.deepEqual(call("credit", refund), credit);
});

test("the CLI accepts a null Bulgarian customer address only when listed in allowMissing", t => {
  const call = ledger(t);
  const sale = { ...invoice, customer: { ...invoice.customer, address: null } };
  const dated = { ...sale, taxPoint: taxPoint - 120, issuedAt: taxPoint - 60, allowMissing: ["customer.address"] };
  call("invoice", sale, false);
  call("invoice", { ...sale, allowMissingCustomerAddress: true }, false);
  for (const allowMissing of [undefined, [], null, true, "customer.address", ["customer.name"], ["customer.address", "seller.address"]])
    call("invoice", { ...dated, allowMissing }, false);
  for (const address of [undefined, "", " "])
    call("invoice", { ...dated, customer: { ...sale.customer, address } }, false);
  for (const field of ["name", "country"])
    call("invoice", { ...dated, customer: { ...sale.customer, [field]: undefined } }, false);
  call("invoice", { ...dated, config: { ...config, seller: { ...config.seller, address: null } } }, false);
  const issued = call("invoice", dated);
  assert.equal(issued.number, "0000000001");
  assert.equal(issued.customer.address, null);
  assert.equal(issued.issuedAt, dated.issuedAt);
  assert.equal("historical" in issued, false);
  assert.equal("allowMissing" in issued, false);
  assert.deepEqual(call("invoice", dated), issued);
  call("invoice", { ...dated, issuedAt: dated.issuedAt + 1 }, false);
  const current = call("invoice", { ...sale, allowMissing: dated.allowMissing, invoiceRef: "order-2", eventRef: "payment-2" });
  assert.equal(current.customer.address, null);
  assert.ok(current.issuedAt >= taxPoint);
});

test("an unclassified VAT amount requires explicit consent and never implies an exemption", t => {
  const call = ledger(t);
  const sale = {
    ...invoice, taxReason: "untaxed", lines: [{ ...line, rate: 0 }], totals: { net: 1000, gross: 1000, vat: 0 },
    customer: { ...invoice.customer, address: null }, allowMissing: ["customer.address", "taxBasis"],
  };
  call("invoice", { ...sale, allowMissing: ["customer.address"] }, false);
  call("invoice", { ...sale, allowMissing: ["taxBasis"] }, false);
  call("invoice", { ...sale, taxReason: "exempt" }, false);
  call("invoice", { ...sale, taxReason: "zero_rate" }, false);
  call("invoice", { ...sale, taxBasis: "Unknown" }, false);
  call("invoice", { ...sale, lines: invoice.lines, totals: invoice.totals }, false);
  call("invoice", { ...sale, dailyRateFallback: true }, false);
  const issued = call("invoice", sale);
  assert.equal(issued.number, "0000000001");
  assert.equal(issued.taxReason, "untaxed");
  assert.equal(issued.vat, 0);
  assert.equal(issued.net, issued.gross);
  assert.equal("taxBasis" in issued, false);
  assert.ok(call("render-invoice", { config, accountId, invoiceRef, number: issued.number }).base64);
  assert.deepEqual(call("invoice", sale), issued);
  call("invoice", { ...sale, allowMissing: ["customer.address"] }, false);
  const adjustment = {
    config, accountId, invoiceRef, eventRef: "refund-1", source: "refund-1", taxPoint, amount: 1000, reason: "Refund",
  };
  call("credit", { ...adjustment, dailyRateFallback: true }, false);
  const credit = call("credit", adjustment);
  assert.equal(credit.taxReason, "untaxed");
  assert.equal(credit.vat, 0);
  assert.equal(credit.gross, -1000);
  assert.deepEqual(call("credit", adjustment), credit);
});

test("the CLI checks historical rate arguments without allocating documents", t => {
  const call = ledger(t);
  const rates = { config, taxPoints: [Date.UTC(2025, 6, 1, 11, 59, 59) / 1000], dryRun: true, directory: null };
  assert.deepEqual(call("historical-rates", rates), { missing: [] });
  call("historical-rates", { ...rates, dryRun: "false" }, false);
  call("historical-rates", { ...rates, dailyRateFallback: "false" }, false);
  call("historical-rates", { ...rates, taxPoints: [0] }, false);
  call("historical-rates", { ...rates, taxPoints: [1.5] }, false);
  assert.deepEqual(call("history", { config, accountId }).items, []);
});

test("the CLI resolves only trusted profiles and preserves the original credit presentation", t => {
  const call = ledger(t);
  const local = { ...config.brand, name: "Local", language: "fr", format: { accent: "#345678" } };
  const options = { ...config, brands: { local, export: { ...config.brand, language: "en" } } };
  const sale = { ...invoice, config: options, brand: "local", presentation: { footer: "shop.test" } };
  call("invoice", { ...sale, presentation: { logo: "secret" } }, false);
  call("invoice", { ...sale, brand: "constructor" }, false);
  const first = call("invoice", sale);
  assert.equal(first.number, "0000000001");
  assert.equal(first.brand.footer, "shop.test");
  assert.equal(first.format.accent, "#345678");
  call("invoice", { ...invoice, config: options }, false);
  call("invoice", { ...sale, brand: "export" }, false);
  assert.deepEqual(call("invoice", { ...sale, presentation: { footer: "renamed.test" } }), first);
  const credit = {
    config: options, accountId, invoiceRef, eventRef: "refund", source: "credit",
    amount: 1200, reason: "Refund", taxPoint,
  };
  call("credit", { ...credit, brand: "export" }, false);
  const issued = call("credit", credit);
  assert.equal(issued.number, "0000000002");
  assert.deepEqual(issued.brand, first.brand);
  assert.deepEqual(issued.format, first.format);
});

test("the CLI issues a paid sale and a subscription renewal and replays credits by source", t => {
  const call = ledger(t);
  const sale = call("invoice", { ...invoice, status: "paid" });
  assert.equal(sale.number, "0000000001");
  assert.equal(sale.gross, 1200);
  assert.equal(sale.format.language, "bg-fr");
  assert.deepEqual(call("invoice", { ...invoice, status: "paid" }), sale);
  call("settle", { config, accountId, invoiceRef, status: "void" }, false);
  call("settle", { config, accountId: "other", invoiceRef, status: "paid" }, false);
  const renewal = call("invoice", {
    ...invoice, eventRef: "payment-2", invoiceRef: "cycle-2",
    lines: [{ ...line, description: "Monthly subscription", start: taxPoint, end: taxPoint + 86400 * 30 }],
  });
  assert.equal(renewal.number, "0000000002");
  assert.equal(renewal.lines[0].start, taxPoint);
  assert.deepEqual(call("settle", { config, accountId, invoiceRef: "cycle-2", status: "paid" }), { ok: true });
  const refund = {
    config, accountId, invoiceRef, eventRef: "refund-1", source: "credit-1",
    amount: 300, reason: "Partial refund", taxPoint,
  };
  const credit = call("credit", refund);
  assert.equal(credit.original.number, sale.number);
  assert.equal(credit.gross, -300);
  assert.deepEqual(call("credit", refund), credit);
  call("credit", { ...refund, amount: 400 }, false);
  const { items } = call("history", { config, accountId });
  assert.deepEqual(items.map((item: { status: string | null }) => item.status), [null, "paid", "paid"]);
  const page = call("history", { config, accountId, limit: 1, offset: 1 });
  assert.equal(page.total, 3);
  assert.equal(page.items[0].number, renewal.number);
  const { base64 } = call("pdf", { config, accountId, number: sale.number });
  assert.equal(Buffer.from(base64, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.equal(call("pdf", { config, accountId, invoiceRef }).base64, base64);
  call("pdf", { config, accountId: "other", invoiceRef }, false);
  call("pdf", { config, accountId: "other", number: sale.number }, false);
  const month = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit" })
    .format(sale.issuedAt * 1000);
  assert.match(call("journal", { config, month }).csv, /test;invoice;0000000001/);
  assert.match(call("vat", { config, quarter: "2026-Q4" }).csv, /country/);
});

test("the CLI preserves French terms and prefix when issuing a credit note", t => {
  const settings = {
    ...config, numbering: { prefix: "EX", minDigits: 4 },
    format: { pageSize: "Letter", accent: "#2266ff" },
    brand: { ...config.brand, logoWidth: 100, logoHeight: 32 },
    seller: { name: "Example SAS", country: "FR", address: "Paris", registration: "123456782", vatId: "FR11123456782" },
  };
  const call = ledger(t, settings);
  const france = {
    legalForm: "SAS", registryCity: "Paris", shareCapitalCents: 500000, customerType: "individual",
    vatOnDebits: true, earlyPaymentDiscount: "Néant", dueAt: taxPoint, serviceAt: taxPoint,
  };
  const order = { ...invoice, config: settings, customer: { name: "Buyer", country: "FR", address: "Lyon" }, france };
  call("invoice", { ...order, allowMissing: ["customer.address"], customer: { ...order.customer, address: null } }, false);
  const sale = call("invoice", order);
  assert.equal(sale.number, "EX-0001");
  assert.equal(sale.format.pageSize, "Letter");
  assert.equal(sale.format.accent, "#2266ff");
  const credit = call("credit", {
    config: settings, accountId, invoiceRef, eventRef: "refund-1", source: "credit-1",
    amount: 1200, reason: "Annulation", taxPoint,
  });
  assert.equal(credit.number, "EX-0002");
  assert.deepEqual(credit.france, france);
});

test("invalid inputs do not consume a number or leak credentials and customer data", t => {
  const call = ledger(t);
  call("invoice", '{"secret":"password"', false);
  call("invoice", { ...invoice, config: { ...config, test: "false" } }, false);
  call("invoice", { ...invoice, config: { ...config, seller: { ...config.seller, registration: "111111111" } } }, false);
  call("invoice", { ...invoice, config: { ...config, test: false } }, false);
  call("invoice", { ...invoice, config: { ...config, format: { password: "secret" } } }, false);
  call("invoice", { ...invoice, currency: "xyz" }, false);
  call("invoice", { ...invoice, totals: { ...invoice.totals, vat: 210 } }, false);
  call("invoice", { ...invoice, lines: [{ ...line, unitNet: Number.MAX_SAFE_INTEGER + 1 }] }, false);
  call("invoice", { ...invoice, status: "invalid" }, false);
  for (const issuedAt of [null, 0, taxPoint + 0.1, String(taxPoint), taxPoint + 86400])
    call("invoice", { ...invoice, issuedAt }, false);
  call("invoice", { ...invoice, historical: { reference: "order-1", issuedAt: taxPoint } }, false);
  call("history", { config, accountId, offset: -1 }, false);
  call("credit", { config, accountId, invoiceRef, eventRef: "refund", taxPoint, source: "credit-1" }, false);
  run("mysql://user:secret@localhost/shop?debug=true", "init", { config }, false);
  assert.equal(call("invoice", invoice).number, "0000000001");
});
