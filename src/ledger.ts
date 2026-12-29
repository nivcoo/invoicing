import { createHash } from "node:crypto";
import { fiscalPosition, seriesFor, verifySeries, type FiscalAccount, type FiscalLedger, type Invoicing } from "./config.js";
import {
  checkCustomer, supportsCurrency, type CreditAllocation, type FiscalAmounts, type InvoiceDates, type IssuedDocument, type OptionalInvoiceField,
} from "./model.js";
import { loadEuroRate, toEuroMinor } from "./exchange.js";
import { renderDocument } from "./pdf.js";
import { brandSnapshot, documentBrand } from "./brand.js";
import { documentFormat } from "./format.js";
import { creditAmounts, type CreditedLine } from "./amounts.js";
import { identifier, testFlag } from "./database.js";

export interface InvoiceOptions {
  invoiceDates?: InvoiceDates;
  issuedAt?: number;
  dailyRateFallback?: boolean;
  allowMissing?: readonly OptionalInvoiceField[];
}

interface Issue extends InvoiceOptions {
  source: string;
  invoice: string;
  event: string;
  amounts: FiscalAmounts;
}

export interface Adjustment {
  source: string;
  amount: number;
  taxPoint: number;
  reason: string;
  transactionOnly?: boolean;
  vat?: number;
  allocations?: CreditAllocation[];
}

type Stored = { account_id: string; invoice_ref: string; snapshot: string };

export async function existingDocument(config: FiscalLedger, account: FiscalAccount, source: string, invoice: string) {
  return documentInSeries(config, account, source, invoice, await verifySeries(config));
}

async function documentInSeries(config: FiscalLedger, account: FiscalAccount, source: string, invoice: string, lastNumber: number) {
  const record = await config.db.prepare(
    `SELECT account_id,invoice_ref,snapshot FROM fiscal_documents
     WHERE provider=? AND source=${identifier(config.db)} AND number BETWEEN ? AND ?`,
  ).bind(config.provider, source, config.firstNumber, lastNumber).first<Stored>();
  if (!record) return null;
  const doc = JSON.parse(record.snapshot) as IssuedDocument;
  if (!doc.brand || !doc.format || record.account_id !== account.id || record.invoice_ref !== invoice ||
      doc.test !== config.test || doc.seller.country !== config.seller.country ||
      doc.seller.registration !== config.seller.registration || seriesFor(config).parse(doc.number) === null)
    throw new Error("Fiscal document identity mismatch");
  return doc;
}

function digest(pdf: Uint8Array) {
  return createHash("sha256").update(pdf).digest("hex");
}

async function storedPdf(config: FiscalLedger, accountId: string, position: number) {
  const row = await config.db.prepare(
    `SELECT pdf,sha256 FROM fiscal_documents WHERE number=? AND account_id=${identifier(config.db)} AND ${testFlag(config.db)}=?`,
  ).bind(position, accountId, Number(config.test))
    .first<{ pdf: number[] | Uint8Array; sha256: string }>();
  if (!row) return null;
  const pdf = new Uint8Array(row.pdf);
  if (digest(pdf) !== row.sha256) throw new Error("Fiscal PDF integrity failure");
  return { pdf, sha256: row.sha256 };
}

export async function readDocumentPdf(config: FiscalLedger, accountId: string, number: string) {
  const through = await verifySeries(config);
  const position = seriesFor(config).parse(number);
  if (position === null || position > through) return null;
  return (await storedPdf(config, accountId, position))?.pdf ?? null;
}

async function deliver(config: Invoicing, account: FiscalAccount, doc: IssuedDocument) {
  const number = doc.number;
  const position = fiscalPosition(config, number);
  const state = await config.db.prepare("SELECT completed_at FROM fiscal_document_state WHERE number=?")
    .bind(position).first<{ completed_at: number | null }>();
  if (!state) throw new Error("Missing fiscal document state");
  if (state.completed_at !== null) return;
  if (config.archive) {
    const stored = await storedPdf(config, account.id, position);
    if (!stored) throw new Error("Missing fiscal document");
    await config.archive.store(number, stored.pdf, stored.sha256);
  }
  await config.notify?.(account, number, doc);
  await config.db.prepare("UPDATE fiscal_document_state SET completed_at=? WHERE number=? AND completed_at IS NULL")
    .bind(Math.floor(Date.now() / 1000), position).run();
}

async function creditedLines(config: Invoicing, original: string, next: number) {
  // The sequence check on insert retries this snapshot if another issue wins the race.
  const { results } = await config.db.prepare(config.db.dialect === "mysql"
    ? `SELECT item.originalLine AS line,-sum(item.gross) AS gross,-sum(item.vat) AS vat,
       coalesce(-sum(item.discountNet),0) AS discountNet,coalesce(sum(item.returnedQuantity),0) AS returnedQuantity
       FROM fiscal_documents d JOIN JSON_TABLE(d.snapshot,'$.lines[*]' COLUMNS(
         originalLine BIGINT PATH '$.originalLine', gross BIGINT PATH '$.gross', vat BIGINT PATH '$.vat',
         discountNet BIGINT PATH '$.discountNet', returnedQuantity BIGINT PATH '$.returnedQuantity'
       )) item ON TRUE WHERE d.original_number=? AND d.provider=? AND d.number<? GROUP BY item.originalLine`
    : `SELECT json_extract(item.value,'$.originalLine') AS line,
      -sum(json_extract(item.value,'$.gross')) AS gross,
      -sum(json_extract(item.value,'$.vat')) AS vat,
      coalesce(-sum(json_extract(item.value,'$.discountNet')),0) AS discountNet,
      coalesce(sum(json_extract(item.value,'$.returnedQuantity')),0) AS returnedQuantity
     FROM fiscal_documents d, json_each(d.snapshot,'$.lines') item
     WHERE d.original_number=? AND d.provider=? AND d.number<? GROUP BY line`,
  ).bind(fiscalPosition(config, original), config.provider, next).all<CreditedLine>();
  return results;
}

export function missingInvoiceFields(doc: IssuedDocument): OptionalInvoiceField[] {
  const fields: OptionalInvoiceField[] = [];
  if (doc.customer.address === null) fields.push("customer.address");
  if (doc.taxReason === "untaxed" && !doc.taxBasis) fields.push("taxBasis");
  return fields;
}

async function persist(config: Invoicing, account: FiscalAccount, issue: Issue, credit?: {
  original: IssuedDocument; adjustment: Adjustment;
}) {
  if (!config.test && !config.archive) throw new Error("Missing fiscal archive");
  if (!credit && issue.amounts.lines.some((line) => line.originalLine !== undefined || line.returnedQuantity !== undefined))
    throw new Error("Invalid invoice line reference");
  const { issuedAt } = issue;
  if (issuedAt !== undefined && (!Number.isSafeInteger(issuedAt) || issuedAt < 1 || issuedAt > Math.floor(Date.now() / 1000)))
    throw new Error("Invalid invoice issue date");
  if (!credit) {
    checkCustomer(issue.amounts.customer, config.seller.country, issue.allowMissing);
    if (issue.amounts.taxReason === "untaxed" && !issue.allowMissing?.includes("taxBasis"))
      throw new Error("Missing fiscal VAT treatment");
  }
  const lastNumber = await verifySeries(config, true);
  if (credit) {
    const original = await documentInSeries(config, account, issue.invoice, issue.invoice, lastNumber);
    if (!original || original.number !== credit.original.number || original.original)
      throw new Error("Fiscal credit origin mismatch");
    credit = { original, adjustment: credit.adjustment };
  }
  const format = credit ? credit.original.format : documentFormat(config.seller.country, config.format);
  let rate = credit?.original.euro?.rate;
  let france = credit?.original.france;
  for (let attempt = 0; attempt < 8; attempt++) {
    const position = await config.db.prepare(
      `SELECT (SELECT coalesce(max(number)+1,?) FROM fiscal_documents) AS next,
        coalesce((SELECT issued_at FROM fiscal_documents ORDER BY number DESC LIMIT 1),0) AS previous,
        coalesce(-sum(gross),0) AS credited,coalesce(-sum(vat),0) AS creditedVat
       FROM fiscal_documents WHERE original_number=?`,
    ).bind(config.firstNumber, credit ? fiscalPosition(config, credit.original.number) : null)
      .first<{ next: number; previous: number; credited: number; creditedVat: number }>();
    const prior = await documentInSeries(config, account, issue.source, issue.invoice, lastNumber);
    if (prior) {
      if (prior.brand.key !== config.brand.key || prior.currency !== issue.amounts.currency ||
          (issuedAt !== undefined && prior.issuedAt !== issuedAt) ||
          (!credit && (prior.net !== issue.amounts.net || prior.vat !== issue.amounts.vat ||
            prior.taxReason !== issue.amounts.taxReason || prior.taxBasis !== issue.amounts.taxBasis ||
            prior.taxPoint !== issue.amounts.taxPoint || (prior.customer.address === null) !== (issue.amounts.customer.address === null))) ||
          prior.gross !== (credit ? -credit.adjustment.amount : issue.amounts.gross) ||
          (credit?.adjustment.vat !== undefined && prior.vat !== -credit.adjustment.vat) ||
          JSON.stringify(prior.original?.allocations) !== JSON.stringify(credit?.adjustment.allocations) ||
          (prior.original?.number ?? null) !== (credit?.original.number ?? null))
        throw new Error("Fiscal replay mismatch");
      await deliver(config, account, prior);
      return prior;
    }
    if (!position || position.next < config.firstNumber || position.next > lastNumber) throw new Error("Fiscal series exhausted");
    if (issuedAt !== undefined && issuedAt < position.previous)
      throw new Error("Invoice precedes the last fiscal document");
    const amounts = credit ? creditAmounts(credit.original, position.credited, credit.adjustment.amount,
      credit.adjustment.taxPoint, {
        creditedVat: position.creditedVat,
        allocations: credit.adjustment.allocations,
        previous: position.credited ? await creditedLines(config, credit.original.number, position.next) : [],
      }) : issue.amounts;
    if (credit?.adjustment.vat !== undefined && credit.adjustment.vat !== -amounts.vat)
      throw new Error("Fiscal credit VAT mismatch");
    if (!supportsCurrency(config.seller.country, amounts.currency))
      throw new Error("Unsupported fiscal currency");
    if (amounts.currency !== "eur" && !credit)
      rate ??= await (config.loadEuroRate ?? loadEuroRate)(amounts.currency, amounts.taxPoint, config.db, issue.dailyRateFallback);
    const converted = (amount: number, credited: number) => credited
      ? toEuroMinor(credited, rate) - toEuroMinor(credited - amount, rate)
      : toEuroMinor(amount, rate);
    const euro = rate ? {
      rate, net: converted(amounts.net, position.credited - position.creditedVat),
      vat: converted(amounts.vat, position.creditedVat),
    } : undefined;
    if (config.seller.country === "FR" && !credit)
      france ??= await config.frenchTerms?.(account, issue.invoice, amounts);
    const customer = france?.customerSiren && !amounts.customer.registration
      ? { ...amounts.customer, registration: france.customerSiren } : amounts.customer;
    const { currency, taxPoint, taxReason, taxBasis, euConsumerVat, mentions, lines, net, vat, gross } = amounts;
    const doc: IssuedDocument = {
      customer, currency, taxPoint, taxReason, lines, net, vat, gross, format,
      ...(issue.invoiceDates !== undefined ? { invoiceDates: issue.invoiceDates } : {}),
      ...(taxBasis !== undefined ? { taxBasis } : {}),
      ...(euConsumerVat ? { euConsumerVat } : {}),
      ...(mentions ? { mentions } : {}),
      brand: credit ? credit.original.brand : brandSnapshot(config.brand),
      ...(france ? { france } : {}), number: seriesFor(config).format(position.next),
      ...(euro ? { euro } : {}),
      issuedAt: issuedAt ?? Math.max(Math.floor(Date.now() / 1000), position.previous),
      test: config.test, seller: credit?.original.seller ?? config.seller,
      original: credit ? {
        number: credit.original.number, issuedAt: credit.original.issuedAt, reason: credit.adjustment.reason,
        ...(credit.adjustment.transactionOnly ? { transactionOnly: true } : {}),
        ...(credit.adjustment.transactionOnly || credit.original.invoiceDates?.transactionOnly
          ? { transactionAt: credit.original.invoiceDates?.paidAt ?? credit.original.taxPoint } : {}),
        ...(credit.adjustment.allocations ? { allocations: credit.adjustment.allocations } : {}),
      } : null,
    };
    const pdf = await renderDocument(doc, credit ? documentBrand(credit.original, config.brand) : config.brand, {
      allowMissing: credit ? missingInvoiceFields(credit.original) : issue.allowMissing,
    });
    if (pdf.byteLength > 1500000) throw new Error("Fiscal PDF too large");
    if (await insertDocument(config, account, issue, doc, pdf, position.next, lastNumber)) {
      await deliver(config, account, doc);
      return doc;
    }
  }
  throw new Error("Concurrent fiscal issuance");
}

async function insertDocument(config: Invoicing, account: FiscalAccount, issue: Issue, doc: IssuedDocument,
  pdf: Uint8Array, next: number, lastNumber: number) {
  const insert = `INSERT INTO fiscal_documents(number,account_id,provider,source,invoice_ref,event_ref,original_number,
    issued_at,tax_point,currency,net,vat,gross,snapshot,pdf,sha256)`;
  const values = [next, account.id, config.provider, issue.source, issue.invoice, issue.event,
    doc.original ? fiscalPosition(config, doc.original.number) : null, doc.issuedAt, doc.taxPoint,
    doc.currency, doc.net, doc.vat, doc.gross, JSON.stringify(doc), pdf, digest(pdf)];
  if (config.db.dialect === "mysql") {
    try {
      await config.db.prepare(`${insert} VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values).run();
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error &&
          (error.code === "ER_DUP_ENTRY" || error.code === "ER_LOCK_DEADLOCK" ||
           (error.code === "ER_SIGNAL_EXCEPTION" && error.message === "Invalid fiscal sequence"))) return false;
      throw error;
    }
  }
  const result = await config.db.prepare(
    `${insert}
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16
       WHERE ?1 BETWEEN ?17 AND ?18 AND ?17=(SELECT coalesce(min(number),?17) FROM fiscal_documents)
         AND NOT EXISTS(SELECT 1 FROM fiscal_documents WHERE number=?17 AND (
           json_extract(snapshot,'$.seller.country') IS NOT json_extract(?14,'$.seller.country') OR
           json_extract(snapshot,'$.seller.registration') IS NOT json_extract(?14,'$.seller.registration') OR
           json_extract(snapshot,'$.test') IS NOT json_extract(?14,'$.test')))
         AND ?1=(SELECT coalesce(max(number)+1,?17) FROM fiscal_documents)
         AND NOT EXISTS(SELECT 1 FROM fiscal_documents WHERE provider=?3 AND source=?4)`,
  ).bind(...values, config.firstNumber, lastNumber).run();
  return result.meta.changes > 0;
}

export async function issueInvoice(config: Invoicing, account: FiscalAccount, event: string, invoice: string,
  amounts: FiscalAmounts, options: InvoiceOptions = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      (options.dailyRateFallback !== undefined && typeof options.dailyRateFallback !== "boolean") ||
      (options.dailyRateFallback && amounts.currency === "eur") ||
      Object.keys(options).some(key => key !== "issuedAt" && key !== "allowMissing" && key !== "dailyRateFallback" && key !== "invoiceDates"))
    throw new Error("Invalid invoice options");
  const { issuedAt, allowMissing, dailyRateFallback, invoiceDates } = options;
  return persist(config, account, { event, source: invoice, invoice, amounts, issuedAt, allowMissing, dailyRateFallback, invoiceDates });
}

export async function issueCredit(config: Invoicing, account: FiscalAccount, event: string, invoice: string,
  original: IssuedDocument, adjustment: Adjustment) {
  if (adjustment.transactionOnly !== undefined && typeof adjustment.transactionOnly !== "boolean")
    throw new Error("Invalid credit date option");
  if (adjustment.allocations !== undefined &&
      (!Array.isArray(adjustment.allocations) || adjustment.allocations.some((entry) => !entry)))
    throw new Error("Invalid fiscal credit allocations");
  const allocations = adjustment.allocations?.map(({ line, amount, quantity }) => ({
    line, amount, ...(quantity === undefined ? {} : { quantity }),
  })).sort((a, b) => a.line - b.line);
  return persist(config, account, { event, invoice, source: adjustment.source, amounts: original },
    { original, adjustment: { ...adjustment, allocations } });
}
