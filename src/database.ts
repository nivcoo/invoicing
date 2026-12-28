type InvoiceValue = string | number | null | Uint8Array;

interface BoundQuery {
  first<T = unknown>(column: string): Promise<T | null>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface InvoiceDatabase {
  readonly dialect?: "mysql";
  prepare(sql: string): { bind(...values: InvoiceValue[]): BoundQuery };
}

export function testFlag(db: InvoiceDatabase, table = "") {
  const field = `json_extract(${table}snapshot,'$.test')`;
  return db.dialect === "mysql" ? `CASE json_unquote(${field}) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END` : field;
}

export function identifier(db: InvoiceDatabase) {
  return db.dialect === "mysql" ? "CAST(? AS BINARY)" : "?";
}
