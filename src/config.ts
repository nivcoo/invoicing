import { invoiceSeries, type InvoiceNumbering } from "../numbering.mjs";
import type { InvoiceDatabase } from "./database.js";
import type { loadEuroRate, loadQuarterRate } from "./exchange.js";
import type { DocumentFormat, FiscalAmounts, FiscalBrand, IssuedDocument, FiscalParty, FrenchTerms } from "./model.js";

export interface FiscalAccount {
  id: string;
}

export interface FiscalArchive {
  store(number: string, pdf: Uint8Array, sha256: string): Promise<void>;
}

export interface FiscalSeries {
  test: boolean;
  firstNumber: number;
  numbering?: InvoiceNumbering;
  seller: FiscalParty;
}

export interface FiscalLedger extends FiscalSeries {
  db: InvoiceDatabase;
  provider: string;
  loadEuroRate?: typeof loadEuroRate;
  loadQuarterRate?: typeof loadQuarterRate;
}

export interface Invoicing extends FiscalLedger {
  archive: FiscalArchive | null;
  brand: FiscalBrand;
  format?: Partial<DocumentFormat>;
  frenchTerms?(account: FiscalAccount, invoice: string, amounts: FiscalAmounts): Promise<FrenchTerms>;
  notify?(account: FiscalAccount, number: string, document: Readonly<IssuedDocument>): Promise<void>;
}

export function seriesFor({ firstNumber, seller, numbering }: FiscalSeries) {
  return invoiceSeries(seller.country, firstNumber, numbering);
}

export function seriesIdentity(config: FiscalSeries) {
  const { seller, test, firstNumber } = config;
  if (typeof seller.registration !== "string" || !seller.registration.trim() || typeof test !== "boolean")
    throw new Error("Invalid fiscal issuer");
  const { lastNumber, format } = seriesFor(config);
  return [firstNumber, lastNumber, format(firstNumber), seller.country, seller.registration, Number(test)];
}

export function fiscalPosition(config: FiscalLedger, number: string) {
  const position = seriesFor(config).parse(number);
  if (position === null) throw new Error("Fiscal series mismatch");
  return position;
}

const latestState = "coalesce((SELECT max(number) FROM fiscal_document_state),0)";
const latestDocument = "coalesce((SELECT max(number) FROM fiscal_documents),0)";

export async function verifyBoundSeries(config: FiscalLedger, writing: boolean) {
  const { db, firstNumber, seller, test } = config;
  const { lastNumber, format } = seriesFor(config);
  const row = await db.prepare(
    `SELECT first_number,limit_number,first_label,seller_country,seller_registration,test_mode
       FROM fiscal_series WHERE id=1 AND ${latestDocument}=${latestState}`,
  ).bind().first<{
    first_number: number; limit_number: number; first_label: string;
    seller_country: string; seller_registration: string; test_mode: number;
  }>();
  if (!row || row.first_number !== firstNumber || row.limit_number !== lastNumber || row.first_label !== format(firstNumber) ||
      row.seller_country !== seller.country || row.seller_registration !== seller.registration ||
      (writing && row.test_mode !== Number(test)))
    throw new Error("Fiscal series mismatch");
  return lastNumber;
}

export async function verifySeries(config: FiscalLedger, writing = false) {
  const { db, firstNumber, seller, provider } = config;
  if (typeof provider !== "string" || !/^[a-z][a-z0-9_-]{0,62}$/.test(provider))
    throw new Error("Invalid fiscal provider");
  if (db.dialect === "mysql") return verifyBoundSeries(config, writing);
  const { lastNumber, format } = seriesFor(config);
  const row = await db.prepare(
    `SELECT ${latestDocument} AS through, ${latestState} AS lastState,
        coalesce((SELECT min(number) FROM fiscal_documents),?1)=?1
        AND NOT EXISTS (SELECT 1 FROM fiscal_documents WHERE number=?1
          AND (json_extract(snapshot,'$.seller.country') IS NOT ?2
            OR json_extract(snapshot,'$.seller.registration') IS NOT ?3
            OR json_extract(snapshot,'$.number') IS NOT ?4
            OR (?5 IS NOT NULL AND json_extract(snapshot,'$.test') IS NOT ?5))) AS valid`,
  ).bind(firstNumber, seller.country, seller.registration, format(firstNumber),
    writing ? Number(config.test) : null).first<{ valid: number; through: number; lastState: number }>();
  if (!row || row.valid !== 1 || row.through !== row.lastState || row.through > lastNumber)
    throw new Error("Fiscal series mismatch");
  return writing ? lastNumber : row.through;
}
