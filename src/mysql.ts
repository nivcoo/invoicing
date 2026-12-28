import { readFile } from "node:fs/promises";
import { Types, type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { seriesFor, seriesIdentity, type FiscalSeries } from "./config.js";
import type { InvoiceDatabase } from "./database.js";

export async function mysqlSchema(series: FiscalSeries, options: { stripe?: boolean } = {}) {
  const { firstNumber } = series;
  const identity = seriesIdentity(series);
  const { lastNumber, lead, minDigits } = seriesFor(series);
  const label = (field: string) =>
    `CONCAT('${lead}',LPAD(${field},GREATEST(${minDigits},CHAR_LENGTH(${field})),'0'))`;
  const sql = await readFile(new URL("../mysql.sql", import.meta.url), "utf8");
  const statements = sql.replaceAll("{{first}}", String(firstNumber)).replaceAll("{{last}}", String(lastNumber))
    .replaceAll("{{number}}", label("NEW.number"))
    .replaceAll("{{original}}", label("NEW.original_number")).split(/^\$\$\s*$/m);
  if (options.stripe) {
    const scans = await readFile(new URL("../mysql-stripe.sql", import.meta.url), "utf8");
    statements.push(...scans.split(/^\$\$\s*$/m));
  }
  return {
    statements: statements.map(statement => statement.trim()),
    seed: {
      sql: `INSERT INTO fiscal_series(id,first_number,limit_number,first_label,seller_country,seller_registration,test_mode,last_number,issued_at)
            VALUES(1,?,?,?,?,?,?,?,0)`,
      bindings: [...identity, firstNumber - 1],
    },
  };
}

export async function initializeMysql(pool: Pool, series: FiscalSeries, options: { stripe?: boolean } = {}) {
  const { statements, seed } = await mysqlSchema(series, options);
  for (const statement of statements) await pool.query(statement);
  await pool.execute(seed.sql, seed.bindings);
}

export function mysqlDatabase(pool: Pool): InvoiceDatabase {
  return {
    dialect: "mysql",
    prepare(sql) {
      return {
        bind(...args) {
          const values = args.map(value => value instanceof Uint8Array ? Buffer.from(value) : value);
          async function rows() {
            const [rows, fields] = await pool.execute<RowDataPacket[]>({ sql, jsonStrings: true }, values);
            for (const field of fields) {
              const { columnType, name } = field;
              if (columnType !== Types.NEWDECIMAL && columnType !== Types.LONGLONG) continue;
              for (const row of rows) {
                if (row[name] === null) continue;
                const value = Number(row[name]);
                if (!Number.isSafeInteger(value)) throw new Error("Invalid invoice query value");
                row[name] = value;
              }
            }
            return rows;
          }
          return {
            async first<T>(column?: string) {
              const [row] = await rows();
              if (!row) return null;
              if (column === undefined) return row as T;
              if (!Object.hasOwn(row, column)) throw new Error("Missing invoice query column");
              return row[column] as T | null;
            },
            async all<T>() {
              return { results: await rows() as T[] };
            },
            async run() {
              const [result] = await pool.execute<ResultSetHeader>(sql, values);
              return { meta: { changes: result.affectedRows } };
            },
          };
        },
      };
    },
  };
}
