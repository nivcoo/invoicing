import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { invoiceSchema, stripeSchema } from "../schema.mjs";
import { seriesIdentity, type FiscalSeries } from "./config.js";
import type { InvoiceDatabase } from "./database.js";

export async function sqliteSchema(series: FiscalSeries, options: { stripe?: boolean } = {}) {
  const identity = seriesIdentity(series);
  const schema = await invoiceSchema(series.firstNumber, series.seller.country, series.numbering);
  const scans = options.stripe ? await stripeSchema() : "";
  const issuer = `CREATE TABLE fiscal_series (
      id INTEGER PRIMARY KEY CHECK(id=1), first_number INTEGER NOT NULL, limit_number INTEGER NOT NULL,
      first_label TEXT NOT NULL, seller_country TEXT NOT NULL, seller_registration TEXT NOT NULL, test_mode INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER fiscal_issuer BEFORE INSERT ON fiscal_documents
    BEGIN
      SELECT RAISE(ABORT,'Fiscal series mismatch') WHERE NOT EXISTS(
        SELECT 1 FROM fiscal_series WHERE seller_country=json_extract(NEW.snapshot,'$.seller.country')
          AND seller_registration=json_extract(NEW.snapshot,'$.seller.registration')
          AND test_mode=json_extract(NEW.snapshot,'$.test') AND NEW.number BETWEEN first_number AND limit_number
          AND (NEW.number<>first_number OR first_label=json_extract(NEW.snapshot,'$.number')));
    END;`;
  return {
    statements: [schema, scans, issuer].filter(Boolean),
    seed: { sql: "INSERT INTO fiscal_series VALUES(1,?,?,?,?,?,?)", bindings: identity },
  };
}

export async function initializeSqlite(db: DatabaseSync, series: FiscalSeries, options: { stripe?: boolean } = {}) {
  const { statements, seed } = await sqliteSchema(series, options);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const statement of statements) db.exec(statement);
    db.prepare(seed.sql).run(...seed.bindings);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function checkRow(row: Record<string, SQLOutputValue>) {
  for (const value of Object.values(row)) {
    if (value !== null && typeof value !== "string" && !(value instanceof Uint8Array) &&
        !Number.isSafeInteger(value))
      throw new Error("Invalid invoice query value");
  }
}

export function sqliteDatabase(db: DatabaseSync): InvoiceDatabase {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      statement.setReadBigInts(false);
      statement.setReturnArrays(false);
      return {
        bind(...values) {
          return {
            async first<T>(column?: string) {
              const row = statement.get(...values);
              if (!row) return null;
              checkRow(row);
              if (column === undefined) return row as T;
              if (!Object.hasOwn(row, column)) throw new Error("Missing invoice query column");
              return row[column] as T | null;
            },
            async all<T>() {
              const rows = statement.all(...values);
              rows.forEach(checkRow);
              return { results: rows as T[] };
            },
            async run() {
              const { changes } = statement.run(...values);
              if (typeof changes !== "number" || !Number.isSafeInteger(changes) || changes < 0)
                throw new Error("Invalid invoice query change count");
              return { meta: { changes } };
            },
          };
        },
      };
    },
  };
}
