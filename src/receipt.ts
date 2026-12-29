import { documentFormat, translationLanguage } from "./format.js";
import { documentLayout, margin } from "./layout.js";
import { supportsCurrency, type DocumentFormat, type FiscalBrand, type FiscalParty } from "./model.js";

export interface PaymentReceipt {
  number: string;
  paidAt: number;
  gross: number;
  currency: string;
  description: string;
  provider: string;
  paymentReference?: string;
  seller: FiscalParty;
  format?: Partial<DocumentFormat>;
  test: boolean;
}

const labels = {
  fr: {
    title: "Reçu de paiement", paidAt: "Date du paiement", provider: "Paiement traité par",
    reference: "Référence du paiement", description: "Prestation", quantity: "Quantité", total: "Montant payé",
    seller: "Vendeur", registration: "N° d’immatriculation", vat: "N° de TVA",
    notice: "Ce reçu confirme votre paiement. Il ne tient pas lieu de facture.",
  },
  en: {
    title: "Payment receipt", paidAt: "Payment date", provider: "Payment processed by",
    reference: "Payment reference", description: "Description", quantity: "Quantity", total: "Amount paid",
    seller: "Seller", registration: "Registration number", vat: "VAT number",
    notice: "This receipt confirms your payment. It does not serve as an invoice.",
  },
};

const clock = (timeZone: string) => new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone,
});
const sofia = clock("Europe/Sofia");
const paris = clock("Europe/Paris");

export async function renderPaymentReceipt(receipt: PaymentReceipt, brand: FiscalBrand): Promise<Uint8Array> {
  const { seller, number, paidAt, currency, gross, provider, description, paymentReference } = receipt;
  if (typeof number !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(number) ||
      !Number.isSafeInteger(gross) || gross < 1 || typeof currency !== "string" ||
      !supportsCurrency(seller.country, currency.toLowerCase()) ||
      !Number.isSafeInteger(paidAt) || paidAt < 1 || paidAt > Date.now() / 1000 ||
      typeof provider !== "string" || !provider.trim() || provider.length > 64 ||
      (paymentReference !== undefined && (typeof paymentReference !== "string" || !paymentReference.trim() ||
        paymentReference.length > 512)) || typeof receipt.test !== "boolean" ||
      ![description, seller.name, seller.address].every(s => typeof s === "string" && s.trim()))
    throw new Error("Invalid payment receipt");

  const format = documentFormat(seller.country, receipt.format);
  const french = (translationLanguage(format.language) ?? "fr") === "fr";
  const label = labels[french ? "fr" : "en"];
  const longNumber = number.length > 25;
  const { right, bottom, accent, ink, grey, paper, regular, bold, wrap, text, aligned, bar, addPage, save } =
    await documentLayout(brand, format, {
      title: label.title.toUpperCase(), subtitle: longNumber ? "" : number, number: longNumber ? label.title : number,
      sample: receipt.test ? "TEST" : undefined, subject: label.title + " " + number, author: seller.name,
      locale: french ? "fr-FR" : "en-GB", timestamp: paidAt,
      content: [seller.name, seller.address, seller.registration, description, paymentReference, provider, brand.footer],
    });
  const city = seller.country === "BG" ? "Sofia" : "Paris";
  const [day, time] = (city === "Sofia" ? sofia : paris).format(paidAt * 1000).split(", ");
  const date = format.dateFormat === "iso" ? day.split("/").reverse().join("-") : day;
  const digits = String(gross).padStart(3, "0");
  const amount = digits.slice(0, -2) + (french ? "," : ".") + digits.slice(-2) + " " + currency.toUpperCase();
  const width = right - margin;
  const half = width / 2;
  let y = 118;

  function space(height: number) {
    if (y + height > bottom) {
      addPage();
      y = 118;
    }
  }

  function paragraph(value: string, size = 10, font = regular, color = ink, max = width) {
    for (const line of wrap(value, max, size, font)) {
      space(size + 6);
      text(line, margin, y, size, font, color);
      y += size + 6;
    }
  }

  addPage();
  if (longNumber) {
    paragraph(number, 11, bold);
    y += 14;
  }
  const processor = provider.trim();
  const lines = wrap(processor[0].toUpperCase() + processor.slice(1), half - 28, 11, bold);
  bar(y, 48 + lines.length * 15, paper);
  text(label.paidAt + " · " + city, margin + 14, y + 12, 9, regular, grey);
  text(date + " " + time, margin + 14, y + 31, 11, bold);
  text(label.provider, margin + half + 14, y + 12, 9, regular, grey);
  lines.forEach((line, i) => text(line, margin + half + 14, y + 31 + i * 15, 11, bold));
  y += 76 + lines.length * 15;
  if (paymentReference) {
    paragraph(label.reference, 9, regular, grey);
    paragraph(paymentReference);
    y += 22;
  }
  text(label.description, margin, y, 9, regular, grey);
  aligned(label.quantity, right, y, 9, regular, 80, grey);
  aligned("1", right, y + 18, 11, bold);
  y += 18;
  paragraph(description, 11, regular, ink, width - 95);
  y += 12;
  space(230);
  bar(y, 47, paper);
  bar(y, 1.5, accent);
  text(label.total, margin + 14, y + 15, 12, bold);
  aligned(amount, right - 14, y + 14, 14, bold);
  y += 80;
  paragraph(label.seller, 9, regular, grey);
  paragraph(seller.name, 11, bold);
  paragraph(seller.address + " · " + seller.country);
  if (seller.registration) paragraph(label.registration + " " + seller.registration);
  if (seller.vatId) paragraph(label.vat + " " + seller.vatId);
  y += 24;
  paragraph(label.notice, 10, regular, grey);

  return save();
}
