type InvoiceValue = string | number | null | Uint8Array;

interface BoundQuery {
  first<T = unknown>(column: string): Promise<T | null>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface InvoiceDatabase {
  prepare(sql: string): { bind(...values: InvoiceValue[]): BoundQuery };
}
