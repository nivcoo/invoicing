import { fiscalPosition, seriesFor, verifySeries, type FiscalLedger } from "./config.js";
import { identifier, testFlag } from "./database.js";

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

export async function fiscalHistory(config: FiscalLedger, accountId: string, cursor?: string,
  page?: { limit: number; offset: number }) {
  const { limit, offset } = page ?? { limit: 20, offset: 0 };
  const { parse, format } = seriesFor(config);
  const lastNumber = await verifySeries(config);
  const before = cursor === undefined ? lastNumber + 1 : parse(cursor);
  if (before === null) return null;
  const scope = `d.account_id=${identifier(config.db)} AND d.number>=? AND d.number<? AND ${testFlag(config.db, "d.")}=?`;
  const { results } = await config.db.prepare(
    `SELECT d.number,d.original_number,d.issued_at,d.gross,d.currency,d.provider,d.invoice_ref,s.status
     FROM fiscal_documents d LEFT JOIN fiscal_settlements s ON s.number=d.number
     WHERE ${scope}
     ORDER BY d.number DESC LIMIT ? OFFSET ?`,
  ).bind(accountId, config.firstNumber, Math.min(before, lastNumber + 1), Number(config.test), limit + 1, offset).all<HistoryRow>();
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

export async function fiscalInvoiceNumber(config: FiscalLedger, accountId: string, invoiceRef: string) {
  const lastNumber = await verifySeries(config);
  const { db } = config;
  const position = await db.prepare(
    `SELECT number FROM fiscal_documents
     WHERE account_id=${identifier(db)} AND provider=? AND source=${identifier(db)} AND original_number IS NULL AND ${testFlag(db)}=?
       AND number BETWEEN ? AND ?`,
  ).bind(accountId, config.provider, invoiceRef, Number(config.test), config.firstNumber, lastNumber).first<number>("number");
  return position === null ? null : seriesFor(config).format(position);
}

type Settlement = "paid" | "void" | "uncollectible";

export async function settleInvoice(config: FiscalLedger, accountId: string, invoiceRef: string, status: Settlement) {
  const number = await fiscalInvoiceNumber(config, accountId, invoiceRef);
  if (!number) throw new Error("Invoice not found");
  await recordSettlement(config, number, status);
  const saved = await config.db.prepare("SELECT status FROM fiscal_settlements WHERE number=?")
    .bind(fiscalPosition(config, number)).first<string>("status");
  if (saved !== status) throw new Error("Conflicting invoice settlement");
}

export async function recordSettlement(config: FiscalLedger, number: string, status: Settlement) {
  if (!["paid", "void", "uncollectible"].includes(status)) throw new Error("Invalid settlement status");
  const conflict = config.db.dialect === "mysql"
    ? "ON DUPLICATE KEY UPDATE status=IF(status='uncollectible',?,status)"
    : `ON CONFLICT(number) DO UPDATE SET status=excluded.status
       WHERE fiscal_settlements.status='uncollectible' AND excluded.status<>'uncollectible'`;
  const query = config.db.prepare(`INSERT INTO fiscal_settlements(number,status) VALUES(?,?) ${conflict}`);
  const position = fiscalPosition(config, number);
  await (config.db.dialect === "mysql" ? query.bind(position, status, status) : query.bind(position, status)).run();
}
