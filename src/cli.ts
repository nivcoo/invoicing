#!/usr/bin/env node
import { constants } from "node:fs";
import { access, lstat, mkdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { json } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { filesystemArchive } from "./filesystem.js";
import { brandSnapshot, documentBrand } from "./brand.js";
import { missingInvoiceFields } from "./ledger.js";
import { translationLanguage } from "./format.js";
import { initializeSqlite, sqliteDatabase, sqliteSchema } from "./sqlite.js";
import { verifyBoundSeries } from "./config.js";
import { supportsCurrency } from "./model.js";
import {
  collectEuroPublication, documentFormat, euVatQuarterCsv, existingDocument, fiscalHistory, fiscalInvoiceNumber,
  historicalRates, invoiceSeries, invoiceTotals,
  issueCredit, issueInvoice, languageFor, priceLine, readDocumentPdf, renderDocument, renderPaymentReceipt, salesJournalCsv, settleInvoice,
  type CreditAllocation, type DocumentFormat, type FiscalAmounts, type FiscalBrand, type FiscalCustomer, type FiscalParty,
  type FrenchTerms, type InvoiceDatabase, type InvoiceDates, type InvoiceNumbering, type Invoicing, type PriceLineInput,
} from "./index.js";

type Input = Record<string, unknown>;
class RequestError extends Error {}

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Expected a JSON object");
  return value as Input;
}

function text(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new RequestError("Invalid " + field);
  return value;
}

function identifier(value: unknown, field: string) {
  const id = text(value, field);
  if (id.trim() !== id || id.length > (field === "accountId" ? 255 : 512))
    throw new RequestError("Invalid " + field);
  return id;
}

function integer(value: unknown, field: string, minimum = 1) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    throw new RequestError("Invalid " + field);
  return value;
}

function party(value: unknown): FiscalParty;
function party(value: unknown, allowMissingAddress: boolean): FiscalCustomer;
function party(value: unknown, allowMissingAddress = false): FiscalCustomer {
  const { name, address, country, registration, vatId } = object(value);
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) throw new RequestError("Invalid country");
  return {
    name: text(name, "name"), address: address === null && allowMissingAddress ? null : text(address, "address"), country,
    registration: registration == null ? null : text(registration, "registration"),
    vatId: vatId == null ? null : text(vatId, "vatId"),
  };
}

function settings(value: unknown) {
  const input = object(value);
  const { test, provider } = input;
  const seller = party(input.seller);
  if (!seller.registration) throw new RequestError("Missing seller registration");
  if (typeof test !== "boolean") throw new RequestError("Expected config.test to be a boolean");
  if (typeof provider !== "string" || !/^[a-z][a-z0-9_-]{0,62}$/.test(provider))
    throw new RequestError("Invalid provider");
  const firstNumber = integer(input.firstNumber, "firstNumber");
  const numbering = input.numbering === undefined ? undefined : object(input.numbering) as InvoiceNumbering;
  invoiceSeries(seller.country, firstNumber, numbering);
  return { test, provider, seller, firstNumber, numbering };
}

function invoiceAmounts(input: Input, country: string, taxPoint: number): FiscalAmounts {
  const currency = text(input.currency, "currency").toLowerCase();
  if (!supportsCurrency(country, currency)) throw new RequestError("Unsupported currency");
  if (!Array.isArray(input.lines)) throw new RequestError("Expected an array of lines");
  const lines = input.lines.map(line => priceLine(object(line) as PriceLineInput));
  const totals = invoiceTotals(lines);
  if (totals.gross <= 0) throw new RequestError("Invoice total must be positive");
  if (input.totals !== undefined) {
    const expected = object(input.totals);
    if (expected.net !== totals.net || expected.vat !== totals.vat || expected.gross !== totals.gross)
      throw new RequestError("Invoice totals mismatch");
  }
  const amounts: FiscalAmounts = {
    customer: party(input.customer, country === "BG"), currency, taxPoint, lines, ...totals,
    taxReason: text(input.taxReason, "taxReason") as FiscalAmounts["taxReason"],
  };
  if (input.taxBasis !== undefined) amounts.taxBasis = text(input.taxBasis, "taxBasis");
  if (input.mentions !== undefined) {
    if (!Array.isArray(input.mentions)) throw new RequestError("Expected an array of mentions");
    amounts.mentions = input.mentions.map(note => text(note, "mention"));
  }
  if (input.euConsumerVat !== undefined) {
    const { scheme, country } = object(input.euConsumerVat);
    if (scheme !== "small_seller" && scheme !== "oss") throw new RequestError("Invalid VAT scheme");
    amounts.euConsumerVat = { scheme, country: text(country, "VAT country") };
  }
  return amounts;
}

function fields<T extends object>(value: unknown, allowed: (keyof T)[]) {
  const data = object(value);
  if (Object.keys(data).some(key => !allowed.includes(key as keyof T)))
    throw new RequestError("Unknown invoice setting");
  return data as T;
}

function invoiceDates(value: unknown): InvoiceDates | undefined {
  if (value === undefined) return;
  const { paidAt, requestedAt, transactionOnly } = fields<InvoiceDates>(value, ["paidAt", "requestedAt", "transactionOnly"]);
  return {
    paidAt: integer(paidAt, "paidAt"),
    ...(requestedAt === undefined ? {} : { requestedAt: integer(requestedAt, "requestedAt") }),
    ...(transactionOnly === undefined ? {} : { transactionOnly }),
  };
}

function formatFor(options: Input, country: string) {
  const format = options.format === undefined ? {} : fields<Partial<DocumentFormat>>(options.format, [
    "language", "pageSize", "dateFormat", "accent", "ink", "muted", "rule", "paper",
  ]);
  if (options.language !== undefined) {
    if (format.language !== undefined) throw new RequestError("Specify language only once");
    format.language = languageFor(country, text(options.language, "language"));
  }
  return documentFormat(country, format);
}

async function logoSource({ logo, png, svg }: Input) {
  if ([logo, png, svg].filter(value => value !== undefined).length !== 1)
    throw new RequestError("Specify one brand logo, PNG or SVG");
  if (png !== undefined) return Buffer.from(text(png, "brand.png"), "base64");
  if (svg !== undefined) return text(svg, "brand.svg");
  const path = text(logo, "brand.logo");
  if (!isAbsolute(path) || !/\.(png|svg)$/i.test(path)) throw new RequestError("Expected an absolute PNG or SVG path");
  const bytes = await readFile(path).catch(() => { throw new RequestError("Cannot read brand logo"); });
  return /\.svg$/i.test(path) ? bytes.toString("utf8") : bytes;
}

let cachedAssets: {
  logo: string | Buffer;
  language: string;
  assets: Awaited<ReturnType<typeof import("../assets.mjs").pdfAssets>>;
} | undefined;

async function brandAssets(profile: Input, language: string) {
  const logo = await logoSource(profile);
  const cached = cachedAssets;
  if (cached?.language === language && (cached.logo === logo ||
      (Buffer.isBuffer(logo) && Buffer.isBuffer(cached.logo) && logo.equals(cached.logo))))
    return cached.assets;
  const { pdfAssets, scriptFont } = await import("../assets.mjs");
  const assets = { ...await pdfAssets(logo, [language]), loadScript: scriptFont };
  cachedAssets = { logo, language, assets };
  return assets;
}

function profiles(options: Input) {
  return options.brands === undefined ? {} : object(options.brands);
}

function formatOptions(value: unknown) {
  return value == null || (Array.isArray(value) && !value.length) ? {} : object(value);
}

interface Presentation {
  brand?: string;
  language?: unknown;
  name?: string;
  footer?: string;
  format?: Partial<DocumentFormat>;
}

async function presentation(options: Input, country: string, overrides: Presentation, original?: DocumentFormat) {
  const key = overrides.brand;
  const brands = profiles(options);
  if (key !== undefined && !Object.hasOwn(brands, key)) throw new RequestError("Unknown invoice brand");
  const profile = object(key === undefined ? options.brand : brands[key]);
  const format = original ?? formatFor({
    language: overrides.language ?? profile.language ?? options.language,
    format: { ...formatOptions(options.format), ...formatOptions(profile.format), ...formatOptions(overrides.format) },
  }, country);
  const brand: FiscalBrand = {
    key, name: text(overrides.name ?? profile.name, "brand.name"), footer: text(overrides.footer ?? profile.footer, "brand.footer"),
    logoWidth: (profile.logoWidth ?? undefined) as number | undefined,
    logoHeight: (profile.logoHeight ?? undefined) as number | undefined,
    ...await brandAssets(profile, translationLanguage(format.language) ?? "fr"),
  };
  return { format, brand };
}

async function readReleaseFile(directory: string, day: string) {
  const path = join(directory, day + ".xml");
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > 1_048_576) throw new RequestError("Invalid ECB release for " + day);
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new RequestError("Cannot read ECB release for " + day);
  }
}

async function execute(command: string, input: Input, db: InvoiceDatabase, base: ReturnType<typeof settings>) {
  const config = { ...base, db };
  if (command === "check") {
    const options = object(input.config);
    const keys = Object.keys(profiles(options));
    for (const key of keys.length ? keys : [undefined]) {
      const { brand } = await presentation(options, base.seller.country, { brand: key });
      brandSnapshot(brand);
    }
    await verifyBoundSeries(config, true);
    if (!base.test || options.archive !== undefined) {
      const directory = text(options.archive, "archive");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (!(await stat(directory)).isDirectory()) throw new RequestError("Invalid archive directory");
      await access(directory, constants.W_OK);
    }
    return { ok: true };
  }
  if (command === "historical-rates") {
    if (!Array.isArray(input.taxPoints) || typeof input.dryRun !== "boolean")
      throw new RequestError("Expected taxPoints and dryRun");
    const directory = input.directory == null ? null : text(input.directory, "directory");
    await verifyBoundSeries(config, true);
    return historicalRates(db, input.taxPoints.map(value => integer(value, "taxPoint")), {
      dryRun: input.dryRun,
      dailyRateFallback: input.dailyRateFallback as boolean | undefined,
      readRelease: directory ? day => readReleaseFile(directory, day) : undefined,
    });
  }
  if (command === "collect-rates") {
    await collectEuroPublication(db, Math.floor(Date.now() / 1000));
    return { ok: true };
  }
  if (command === "journal" || command === "vat") {
    const stream = command === "journal" ? await salesJournalCsv(config, text(input.month, "month"))
      : await euVatQuarterCsv(config, text(input.quarter, "quarter"));
    if (!stream) throw new RequestError("Invalid reporting period");
    return { csv: await new Response(stream).text() };
  }
  const accountId = identifier(input.accountId, "accountId");
  if (command === "history") {
    const cursor = input.cursor === undefined ? undefined : text(input.cursor, "cursor");
    const limit = input.limit === undefined ? 20 : integer(input.limit, "limit");
    const offset = input.offset === undefined ? 0 : integer(input.offset, "offset", 0);
    if (limit > 100) throw new RequestError("History limit exceeds 100");
    const page = input.limit === undefined && input.offset === undefined ? undefined : { limit, offset };
    const history = await fiscalHistory(config, accountId, cursor, page);
    if (!history) throw new RequestError("Invalid cursor");
    return history;
  }
  if (command === "pdf") {
    if ((input.number === undefined) === (input.invoiceRef === undefined))
      throw new RequestError("Expected either number or invoiceRef");
    const number = input.number === undefined
      ? await fiscalInvoiceNumber(config, accountId, identifier(input.invoiceRef, "invoiceRef"))
      : text(input.number, "number");
    const pdf = number && await readDocumentPdf(config, accountId, number);
    if (!pdf) throw new RequestError("Document not found");
    return { base64: Buffer.from(pdf).toString("base64") };
  }
  const invoice = identifier(input.invoiceRef, "invoiceRef");
  if (command === "settle") {
    const { status } = input;
    if (status !== "paid" && status !== "void" && status !== "uncollectible")
      throw new RequestError("Invalid settlement status");
    await settleInvoice(config, accountId, invoice, status);
    return { ok: true };
  }
  const account = { id: accountId };
  const options = object(input.config);
  const country = base.seller.country;
  if (command === "render-invoice") {
    fields<Input>(input, ["config", "accountId", "invoiceRef", "number", "invoiceDates"]);
    const number = text(input.number, "number");
    const dates = invoiceDates(input.invoiceDates);
    const original = await existingDocument(config, account, invoice, invoice);
    if (!original || original.original || original.number !== number || !await readDocumentPdf(config, accountId, number))
      throw new RequestError("Invoice not found");
    const { brand } = await presentation(options, country, { brand: original.brand.key }, original.format);
    const document = dates ? { ...original, invoiceDates: dates } : original;
    const pdf = await renderDocument(document, documentBrand(original, brand), {
      allowMissing: missingInvoiceFields(original),
    });
    return { base64: Buffer.from(pdf).toString("base64") };
  }
  const event = identifier(input.eventRef, "eventRef");
  const taxPoint = integer(input.taxPoint, "taxPoint");
  const archive = config.test && options.archive === undefined ? null : filesystemArchive(text(options.archive, "archive"), country);
  if (command === "invoice") {
    if (input.status !== undefined && input.status !== "paid") throw new RequestError("Invalid invoice status");
    fields<Input>(input, [
      "config", "accountId", "invoiceRef", "eventRef", "taxPoint", "issuedAt", "status", "brand", "language", "presentation",
      "currency", "customer", "taxReason", "taxBasis", "mentions", "euConsumerVat", "france", "lines", "totals",
      "allowMissing", "dailyRateFallback", "invoiceDates",
    ]);
    const { allowMissing } = input;
    if (allowMissing !== undefined && !Array.isArray(allowMissing)) throw new RequestError("Invalid invoice options");
    const issuedAt = input.issuedAt === undefined ? undefined : integer(input.issuedAt, "issuedAt");
    const amounts = invoiceAmounts(input, country, taxPoint);
    const overrides = fields<Presentation>(input.presentation ?? {}, ["brand", "language", "name", "footer", "format"]);
    const selected = overrides.brand ?? input.brand;
    const brand = selected === undefined ? undefined : identifier(selected, "brand");
    if (!brand && Object.keys(profiles(options)).length) throw new RequestError("Missing invoice brand");
    const view = await presentation(options, country, { ...overrides, brand, language: overrides.language ?? input.language });
    const issuance: Invoicing = { ...config, archive, ...view };
    if (country === "FR") issuance.frenchTerms = async () => fields<FrenchTerms>(input.france, [
      "legalForm", "enterpriseType", "shareCapitalCents", "registryCity", "deliveryAddress", "vatOnDebits",
      "customerType", "customerSiren", "serviceAt", "customerBillingAddress", "sellerBillingAddress",
      "purchaseOrder", "dueAt", "earlyPaymentDiscount", "latePaymentRate",
    ]);
    const document = await issueInvoice(issuance, account, event, invoice, amounts, {
      issuedAt, allowMissing, invoiceDates: invoiceDates(input.invoiceDates),
      dailyRateFallback: input.dailyRateFallback as boolean | undefined,
    });
    if (input.status === "paid") await settleInvoice(config, accountId, invoice, input.status);
    return document;
  }
  fields<Input>(input, [
    "config", "accountId", "invoiceRef", "eventRef", "taxPoint", "source", "amount", "reason", "vat", "allocations", "brand", "transactionOnly",
  ]);
  const source = identifier(input.source, "source");
  if (source === invoice) throw new RequestError("Credit source must differ from invoiceRef");
  const original = await existingDocument(config, account, invoice, invoice);
  if (!original || original.original) throw new RequestError("Invoice not found");
  if (input.brand !== undefined && input.brand !== original.brand.key) throw new RequestError("Fiscal brand mismatch");
  const { brand } = await presentation(options, country, { brand: original.brand.key }, original.format);
  return issueCredit({ ...config, archive, brand }, account, event, invoice, original, {
    source, taxPoint, amount: integer(input.amount, "amount"), reason: text(input.reason, "reason"),
    vat: input.vat === undefined ? undefined : integer(input.vat, "vat", 0),
    transactionOnly: input.transactionOnly as boolean | undefined,
    allocations: input.allocations as CreditAllocation[] | undefined,
  });
}

async function receipt(input: Input) {
  fields<Input>(input, ["config", "number", "paidAt", "gross", "currency", "description", "provider", "paymentReference", "brand"]);
  const options = object(input.config);
  const seller = party(options.seller);
  const test = options.test;
  if (typeof test !== "boolean") throw new RequestError("Expected config.test to be a boolean");
  const key = input.brand === undefined ? undefined : identifier(input.brand, "brand");
  if (!key && Object.keys(profiles(options)).length) throw new RequestError("Missing receipt brand");
  const { brand, format } = await presentation(options, seller.country, { brand: key });
  const pdf = await renderPaymentReceipt({
    seller, format, test,
    number: identifier(input.number, "number"), paidAt: integer(input.paidAt, "paidAt"),
    gross: integer(input.gross, "gross"), currency: text(input.currency, "currency"),
    description: text(input.description, "description"), provider: text(input.provider, "provider"),
    paymentReference: input.paymentReference == null ? undefined : text(input.paymentReference, "paymentReference"),
  }, brand);
  return { base64: Buffer.from(pdf).toString("base64") };
}

async function batch(db?: InvoiceDatabase) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    try {
      const { command, input } = object(JSON.parse(line));
      if (db ? command !== "invoice" && command !== "credit" && command !== "render-invoice" : command !== "receipt")
        throw new RequestError("Invalid batch command");
      const data = object(input);
      const result = db ? await execute(String(command), data, db, settings(data.config)) : await receipt(data);
      process.stdout.write(JSON.stringify({ result }) + "\n");
    } catch (error) {
      process.stdout.write(JSON.stringify({ error: errorMessage(error) }) + "\n");
      process.exitCode = 1;
      process.stdin.destroy();
      return;
    }
  }
}

async function main() {
  const command = process.argv[2];
  const commands = ["schema", "init", "check", "invoice", "credit", "batch", "receipt", "receipt-batch", "settle", "history",
    "pdf", "render-invoice", "journal", "vat", "collect-rates", "historical-rates"];
  if (process.argv.length !== 3 || !commands.includes(command))
    throw new RequestError("Expected one of " + commands.join(", "));
  if (command === "batch") return withDatabase(null, batch);
  if (command === "receipt-batch") return batch();
  const input = object(await json(process.stdin));
  if (command === "receipt") return receipt(input);
  const base = settings(input.config);
  if (command === "schema") {
    if (input.driver === "sqlite") return sqliteSchema(base);
    if (input.driver !== "mysql" && input.driver !== "mariadb") throw new RequestError("Unsupported database driver");
    const { mysqlSchema } = await import("./mysql.js");
    return mysqlSchema(base);
  }
  return withDatabase(command === "init" ? base : null, db => execute(command, input, db, base));
}

async function withDatabase(init: ReturnType<typeof settings> | null, run: (db: InvoiceDatabase) => Promise<unknown>) {
  const url = text(process.env.INVOICING_DATABASE_URL, "INVOICING_DATABASE_URL");
  if (url.startsWith("mysql://")) {
    const dsn = new URL(url);
    if (!dsn.hostname || !dsn.username || dsn.pathname.length < 2 || dsn.search || dsn.hash)
      throw new RequestError("Invalid MySQL URL");
    const tls = process.env.INVOICING_MYSQL_TLS ?? "false";
    if (tls !== "true" && tls !== "false") throw new RequestError("Invalid INVOICING_MYSQL_TLS");
    const { createPool } = await import("mysql2/promise").catch(() => {
      throw new RequestError("Install mysql2 to use MySQL or MariaDB");
    });
    const { mysqlDatabase, initializeMysql } = await import("./mysql.js");
    const ca = process.env.INVOICING_MYSQL_CA;
    const pool = createPool({
      uri: url, timezone: "Z", socketPath: process.env.INVOICING_MYSQL_SOCKET || undefined,
      ssl: tls === "true" || ca ? { rejectUnauthorized: true, verifyIdentity: true, ca: ca ? await readFile(ca) : undefined } : undefined,
    });
    try {
      if (init) {
        await initializeMysql(pool, init);
        return { ok: true };
      }
      return await run(mysqlDatabase(pool));
    } finally {
      await pool.end();
    }
  }
  const path = url.startsWith("file:") ? fileURLToPath(url) : url;
  if (path.includes("://") || path === ":memory:") throw new RequestError("Expected a SQLite path or MySQL URL");
  if (!init) await access(path);
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(path, { timeout: 5000 });
  try {
    if (init) {
      await initializeSqlite(sqlite, init);
      return { ok: true };
    }
    return await run(sqliteDatabase(sqlite));
  } finally {
    sqlite.close();
  }
}

const publicErrors = new Set([
  "Invalid payment receipt", "Fiscal brand mismatch", "Invalid fiscal brand", "Invalid fiscal logo dimensions",
  "Invalid invoice options", "Invalid invoice dates", "Invalid fiscal address", "Invalid invoice issue date", "Invoice precedes the last fiscal document",
  "Invalid ECB publication date", "Invalid or ambiguous ECB publication", "Invalid ECB exchange rate",
  "Conflicting ECB publications",
  "Fiscal series mismatch", "Fiscal series exhausted", "Fiscal replay mismatch", "Fiscal document identity mismatch",
  "Fiscal credit origin mismatch", "Fiscal credit VAT mismatch", "Concurrent fiscal issuance", "Invalid fiscal credit",
  "Missing fiscal archive", "Conflicting invoice settlement", "Invoice not found", "Fiscal PDF integrity failure",
]);

function errorMessage(error: unknown) {
  return error instanceof RequestError || (error instanceof Error &&
    (publicErrors.has(error.message) || /^Invalid ECB release for \d{4}-\d{2}-\d{2}$/.test(error.message))) ? error.message :
    error instanceof SyntaxError ? "Invalid JSON" : "Invoicing command failed";
}

try {
  const result = await main();
  if (result !== undefined) process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) {
  process.stderr.write(JSON.stringify({ error: errorMessage(error) }) + "\n");
  process.exitCode = 1;
}
