export interface InvoiceNumbering {
  prefix?: string;
  minDigits?: number;
}
export function isInvoiceNumber(country: string, value: unknown): value is string;
export function invoiceSeries(country: string, firstNumber: number, numbering?: InvoiceNumbering): {
  lastNumber: number;
  lead: string;
  minDigits: number;
  format(position: number): string;
  parse(value: string): number | null;
};
