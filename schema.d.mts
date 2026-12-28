import type { InvoiceNumbering } from "./numbering.mjs";
export function invoiceSchema(firstNumber: number, country?: string, numbering?: InvoiceNumbering): Promise<string>;
export function stripeSchema(): Promise<string>;
