import type { EuroRate } from "./exchange.js";

export const translationLanguages = [
  "en", "fr", "de", "es", "it", "nl", "pt", "ru", "pl", "tr", "ro", "uk", "vi", "id",
  "ar", "hi", "ja", "ko", "zh", "bn",
] as const;
export type TranslationLanguage = typeof translationLanguages[number];
export type DocumentLanguage = `bg-${TranslationLanguage}` | `fr-${Exclude<TranslationLanguage, "fr">}` | "fr";

export interface DocumentFormat {
  language: DocumentLanguage;
  pageSize: "A4" | "Letter";
  dateFormat: "dmy" | "iso";
  accent: string;
  ink?: string;
  muted?: string;
  rule?: string;
  paper?: string;
}

export interface FrenchTerms {
  legalForm: string;
  enterpriseType?: "company" | "individual";
  shareCapitalCents?: number;
  registryCity?: string;
  deliveryAddress?: string;
  vatOnDebits: boolean;
  customerType: "business" | "individual";
  customerSiren?: string;
  serviceAt?: number;
  customerBillingAddress?: string;
  sellerBillingAddress?: string;
  purchaseOrder?: string;
  dueAt: number;
  earlyPaymentDiscount: string;
  latePaymentRate?: string;
}

export interface FiscalParty {
  name: string;
  address: string;
  country: string;
  vatId: string | null;
  registration: string | null;
}

export type FiscalCustomer = Omit<FiscalParty, "address"> & { address: string | null };

const optionalFields = ["customer.address", "taxBasis"] as const;
export type OptionalInvoiceField = typeof optionalFields[number];

export function checkCustomer(customer: FiscalCustomer, sellerCountry: string, allowMissing: readonly OptionalInvoiceField[] = []) {
  if (!Array.isArray(allowMissing) || allowMissing.some(field => !optionalFields.includes(field)))
    throw new Error("Invalid invoice options");
  if (typeof customer.name !== "string" || !customer.name.trim() ||
      typeof customer.country !== "string" || !/^[A-Z]{2}$/.test(customer.country))
    throw new Error("Invalid fiscal customer");
  if (customer.address === null && sellerCountry === "BG" && allowMissing.includes("customer.address")) return;
  if (typeof customer.address !== "string" || !customer.address.trim()) throw new Error("Invalid fiscal address");
}

export interface FiscalLine {
  description: string;
  kind: "goods" | "services";
  unit?: string;
  discountNet?: number;
  taxBasis?: string;
  originalLine?: number;
  returnedQuantity?: number;
  quantity: number;
  start: number | null;
  end: number | null;
  net: number;
  vat: number;
  gross: number;
  rate: number;
}

export function operationKind(lines: FiscalLine[]): "goods" | "services" | "mixed" {
  const hasGoods = lines.some((line) => line.kind === "goods");
  const hasServices = lines.some((line) => line.kind === "services");
  return hasGoods && hasServices ? "mixed" : hasGoods ? "goods" : "services";
}

export function supportsCurrency(country: string, currency: string) {
  return currency === "eur" || (country === "BG" && (currency === "usd" || currency === "gbp"));
}

export interface FiscalAmounts {
  customer: FiscalCustomer;
  currency: string;
  taxPoint: number;
  /** Cross-border EU consumer service. Country is the VAT jurisdiction at supply. */
  euConsumerVat?: { scheme: "small_seller" | "oss"; country: string };
  taxReason: "standard" | "reverse_charge" | "outside_eu" | "franchise" | "exempt" | "zero_rate" | "untaxed";
  taxBasis?: string;
  mentions?: string[];
  lines: FiscalLine[];
  net: number;
  vat: number;
  gross: number;
}

export interface FiscalBrand {
  key?: string;
  name: string;
  wordmark: string;
  logoWidth?: number;
  logoHeight?: number;
  fonts: readonly string[];
  scripts?: Partial<Record<TranslationLanguage, string>>;
  loadScript?: (code: TranslationLanguage) => Promise<string | undefined>;
  footer: string;
}

export interface CreditAllocation {
  line: number;
  amount: number;
  quantity?: number;
}

export interface InvoiceDates {
  paidAt: number;
  requestedAt?: number;
  transactionOnly?: boolean;
}

export interface FiscalDocument extends FiscalAmounts {
  invoiceDates?: InvoiceDates;
  euro?: { rate: EuroRate; net: number; vat: number };
  format?: DocumentFormat;
  france?: FrenchTerms;
  number: string;
  issuedAt: number;
  test: boolean;
  seller: FiscalParty;
  original: {
    number: string;
    issuedAt: number;
    transactionAt?: number;
    transactionOnly?: boolean;
    reason: string;
    allocations?: CreditAllocation[];
  } | null;
}

export interface IssuedDocument extends FiscalDocument {
  brand: Pick<FiscalBrand, "key" | "name" | "footer" | "logoWidth" | "logoHeight"> & { logoSha256: string };
  format: DocumentFormat;
}
