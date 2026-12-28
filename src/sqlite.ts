import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { InvoiceDatabase } from "./database.js";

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
