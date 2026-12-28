import { invoiceSeries, type InvoiceNumbering } from "../numbering.mjs";
import type { InvoiceDatabase } from "./database.js";
import type { loadEuroRate, loadQuarterRate } from "./exchange.js";
import type { DocumentFormat, FiscalAmounts, FiscalBrand, FiscalDocument, FiscalParty, FrenchTerms } from "./model.js";

export interface FiscalAccount {
  id: string;
  owner_user_id: string;
}

export interface FiscalArchive {
  store(number: string, pdf: Uint8Array, sha256: string): Promise<void>;
}

export interface Invoicing {
  db: InvoiceDatabase;
  provider: string;
  archive: FiscalArchive | null;
  test: boolean;
  firstNumber: number;
  numbering?: InvoiceNumbering;
  seller: FiscalParty;
  brand: FiscalBrand;
  format?: Partial<DocumentFormat>;
  loadEuroRate?: typeof loadEuroRate;
  loadQuarterRate?: typeof loadQuarterRate;
  frenchTerms?(account: FiscalAccount, invoice: string, amounts: FiscalAmounts): Promise<FrenchTerms>;
  notify(account: FiscalAccount, number: string, document: Readonly<FiscalDocument>): Promise<void>;
}

export function seriesFor({ firstNumber, seller, numbering }: Invoicing) {
  return invoiceSeries(seller.country, firstNumber, numbering);
}

export function fiscalPosition(config: Invoicing, number: string) {
  const position = seriesFor(config).parse(number);
  if (position === null) throw new Error("Fiscal series mismatch");
  return position;
}

export async function verifySeries(config: Invoicing) {
  const { db, firstNumber, seller, provider } = config;
  if (typeof provider !== "string" || !/^[a-z][a-z0-9_-]{0,62}$/.test(provider))
    throw new Error("Invalid fiscal provider");
  const { lastNumber, format } = seriesFor(config);
  const valid = await db.prepare(
    `SELECT coalesce((SELECT min(number) FROM fiscal_documents),?1)=?1
        AND coalesce((SELECT max(number) FROM fiscal_documents),?1)<=?2
        AND NOT EXISTS (SELECT 1 FROM fiscal_documents WHERE number=?1
          AND (json_extract(snapshot,'$.seller.country') IS NOT ?3
            OR json_extract(snapshot,'$.seller.registration') IS NOT ?4
            OR json_extract(snapshot,'$.number') IS NOT ?5)) AS valid`,
  ).bind(firstNumber, lastNumber, seller.country, seller.registration, format(firstNumber)).first<number>("valid");
  if (valid !== 1) throw new Error("Fiscal series mismatch");
  return lastNumber;
}
