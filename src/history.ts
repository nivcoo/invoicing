import { seriesFor, verifySeries, type Invoicing } from "./config.js";

interface HistoryRow {
  number: number;
  original_number: number | null;
  issued_at: number;
  gross: number;
  currency: string;
  provider: string;
  invoice_ref: string;
  status: "paid" | "void" | "uncollectible" | null;
}

export async function fiscalHistory(config: Invoicing, accountId: string, cursor?: string,
  page?: { limit: number; offset: number }) {
  const { limit, offset } = page ?? { limit: 20, offset: 0 };
  const { parse, format, lastNumber } = seriesFor(config);
  const before = cursor === undefined ? lastNumber + 1 : parse(cursor);
  if (before === null) return null;
  await verifySeries(config);
  const scope = "d.account_id=? AND d.number>=? AND d.number<? AND json_extract(d.snapshot,'$.test')=?";
  const { results } = await config.db.prepare(
    `SELECT d.number,d.original_number,d.issued_at,d.gross,d.currency,d.provider,d.invoice_ref,s.status
     FROM fiscal_documents d LEFT JOIN fiscal_settlements s ON s.number=d.number
     WHERE ${scope}
     ORDER BY d.number DESC LIMIT ? OFFSET ?`,
  ).bind(accountId, config.firstNumber, before, Number(config.test), limit + 1, offset).all<HistoryRow>();
  const items = results.slice(0, limit).map((row) => {
    const credit = row.original_number !== null;
    return {
      number: format(row.number), originalNumber: row.original_number === null ? null : format(row.original_number),
      date: row.issued_at, amount: row.gross, currency: row.currency, status: credit ? null : row.status ?? "open",
      provider: row.provider, invoiceRef: row.invoice_ref,
    };
  });
  const next = results.length > limit ? items.at(-1)!.number : null;
  if (!page) return { items, next };
  const total = cursor === undefined && !offset && !next ? items.length : await config.db.prepare(
    `SELECT count(*) AS total FROM fiscal_documents d WHERE ${scope}`,
  ).bind(accountId, config.firstNumber, lastNumber + 1, Number(config.test)).first<number>("total");
  return { items, next, total: total ?? 0, limit };
}

export async function fiscalInvoiceNumber(config: Invoicing, accountId: string, invoiceRef: string) {
  const lastNumber = await verifySeries(config);
  return config.db.prepare(
    `SELECT json_extract(snapshot,'$.number') AS number FROM fiscal_documents
     WHERE account_id=? AND provider=? AND source=? AND original_number IS NULL AND json_extract(snapshot,'$.test')=?
       AND number BETWEEN ? AND ?`,
  ).bind(accountId, config.provider, invoiceRef, Number(config.test), config.firstNumber, lastNumber).first<string>("number");
}
