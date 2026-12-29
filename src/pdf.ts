import { isInvoiceNumber } from "../numbering.mjs";
import type { PDFPage } from "pdf-lib";
import { documentFormat, translationLanguage } from "./format.js";
import { logoSize } from "./brand.js";
import { frenchMentions } from "./france.js";
import { documentLabels } from "./labels.js";
import { levEquivalent, levPerEuro } from "./lev.js";
import { discountLabel, itemLabel } from "./locales/categories.js";
import { documentTaxes } from "./tax.js";
import { invoiceTotals } from "./pricing.js";
import { checkCustomer, operationKind, supportsCurrency, type FiscalBrand, type FiscalCustomer, type FiscalDocument, type OptionalInvoiceField } from "./model.js";
import { toEuroMinor, validateEuroRate } from "./exchange.js";

const margin = 40;
const calendar = (timeZone: string) => new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone,
});
const sofia = calendar("Europe/Sofia");
const paris = calendar("Europe/Paris");

function checkDocument(doc: FiscalDocument, allowMissing?: readonly OptionalInvoiceField[]) {
  const currency = doc.currency.toLowerCase();
  if (!isInvoiceNumber(doc.seller.country, doc.number) || !supportsCurrency(doc.seller.country, currency) ||
      (currency === "eur" ? doc.euro !== undefined : !doc.euro) || !doc.lines.length ||
      !doc.seller.registration || (doc.mentions !== undefined &&
        (!Array.isArray(doc.mentions) || doc.mentions.length > 32 ||
          doc.mentions.some((note) => typeof note !== "string" || !note.trim() || note.length > 1024))))
    throw new Error("Invalid fiscal document");
  if (typeof doc.seller.address !== "string" || !doc.seller.address.trim()) throw new Error("Invalid fiscal address");
  checkCustomer(doc.customer, doc.seller.country, allowMissing);
  if (doc.original && (!isInvoiceNumber(doc.seller.country, doc.original.number) || doc.number === doc.original.number ||
      doc.original.issuedAt > doc.issuedAt))
    throw new Error("Invalid credit note reference");
  for (const line of doc.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
        !Number.isFinite(line.rate) || line.rate < 0 || line.rate > 100 ||
        (line.start !== null && line.end !== null && line.end <= line.start))
      throw new Error("Invalid fiscal line");
  }
  const { net, vat, gross } = invoiceTotals(doc.lines);
  if (doc.net !== net || doc.vat !== vat || doc.gross !== gross)
    throw new Error("Invalid fiscal totals");
  if ((doc.original ? doc.gross > 0 : doc.gross < 0) ||
      (doc.taxReason !== "standard" && doc.lines.some((line) => line.vat || line.rate)))
    throw new Error("Inconsistent fiscal amounts");
  if (doc.euro) {
    const { rate } = doc.euro;
    validateEuroRate(rate, currency, doc.taxPoint, !!doc.original);
    if (doc.lines.some((line) => line.rate !== doc.lines[0].rate))
      throw new Error("Multiple VAT rates in a foreign currency");
    for (const field of ["net", "vat"] as const) {
      const value = doc.euro[field];
      if (!Number.isSafeInteger(value) || (value && Math.sign(value) !== Math.sign(doc[field])) ||
          Math.abs(value - toEuroMinor(doc[field], rate)) > (doc.original ? 1 : 0))
        throw new Error("Invalid fiscal EUR equivalent");
    }
  }
}

export async function renderDocument(doc: FiscalDocument, brand: FiscalBrand,
  options: { allowMissing?: readonly OptionalInvoiceField[] } = {}): Promise<Uint8Array> {
  const format = documentFormat(doc.seller.country, doc.format);
  checkDocument(doc, options.allowMissing);
  const [{ PDFDocument, PageSizes, rgb }, { documentText }] = await Promise.all([
    import("pdf-lib"), import("./text.js"),
  ]);
  function colorFromHex(hex: string) {
    const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return rgb(channel(1), channel(3), channel(5));
  }
  const frenchIssuer = doc.seller.country === "FR";
  const { groups, basis, serviceRule } = documentTaxes(doc, options.allowMissing);
  const mentions = frenchIssuer || doc.france ? frenchMentions(doc) : [];
  const isService = operationKind(doc.lines) === "services";
  const mainLocale = frenchIssuer ? "fr" : "bg";
  const translation = translationLanguage(format.language);
  if (basis) mentions.push(basis);
  if (doc.mentions) mentions.push(...doc.mentions);
  const issuerCalendar = frenchIssuer ? paris : sofia;
  const pageSize = PageSizes[format.pageSize];
  const [width, height] = pageSize;
  const right = width - margin;
  const compact = doc.lines.length > 1;
  const pageTop = compact ? 110 : 118;
  const bottom = height - 72;
  const accent = colorFromHex(format.accent);
  const ink = colorFromHex(format.ink ?? "#202127");
  const grey = colorFromHex(format.muted ?? "#545761");
  const rule = colorFromHex(format.rule ?? "#d9d6d1");
  const paper = colorFromHex(format.paper ?? "#f9f8f5");
  const { logoWidth, logoHeight } = logoSize(brand);
  const labels = documentLabels(format.language);
  const { primary, secondary, both } = labels;
  const headingHeight = secondary ? 41 : 28;
  const decimal = primary.locale === "en-GB" ? "." : ",";
  const percent = primary.locale === "fr-FR" ? " %" : "%";
  const number = primary.number + " " + doc.number;
  const kind = doc.original ? "credit" : "invoice";
  const title = primary[kind].toUpperCase();
  const subtitle = secondary ? secondary[kind] + "    /    " + number : number;
  const chargeVat = doc.taxReason === "standard" || doc.taxReason === "zero_rate";
  const showVat = chargeVat || doc.taxReason === "untaxed";

  function date(seconds: number) {
    if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error("Invalid fiscal date");
    const value = issuerCalendar.format(seconds * 1000);
    if (format.dateFormat === "iso") return value.split("/").reverse().join("-");
    return primary.locale === "bg-BG" ? value.replaceAll("/", ".") : value;
  }

  function amount(cents: number, quantity = 1) {
    const fixed = (cents / quantity / 100).toFixed(quantity === 1 ? 2 : 6);
    return fixed.replace(/(\.\d{2,}?)0+$/, "$1").replace(".", decimal);
  }

  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle((doc.test ? "TEST • " : "") + both(kind) + " " + number);
  pdf.setAuthor(doc.seller.name);
  pdf.setCreator(brand.name);
  pdf.setLanguage(primary.locale);
  pdf.setCreationDate(new Date(doc.issuedAt * 1000));
  const { regular, bold, measure, draw } = await documentText(pdf, brand, format.language);
  const logo = await pdf.embedPng(brand.wordmark);
  let page: PDFPage;
  let y = 0;

  function wrap(value: string, maxWidth: number, size: number, font = regular) {
    const text = value.normalize("NFC").trim().replace(/\s+/gu, " ");
    if (!text || text.length > 4096)
      throw new Error("Missing or unsupported fiscal text");
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      const next = line ? line + " " + word : word;
      if (measure(next, size, font) <= maxWidth) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      if (measure(word, size, font) <= maxWidth) {
        line = word;
        continue;
      }
      line = "";
      for (const c of word) {
        if (measure(line + c, size, font) > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += c;
      }
    }
    return [...lines, line];
  }

  function text(value: string, x: number, top: number, size = 10, font = regular, color = ink, max?: number) {
    const measured = max === undefined ? 0 : measure(value, size, font);
    const fitted = max !== undefined && measured > max ? size * max / measured : size;
    if (fitted < 7) throw new Error("Fiscal label exceeds column width");
    draw(page, value, x, height - top - size, fitted, font, color);
  }

  function aligned(value: string, x: number, top: number, size: number, font = regular, max = 270, color = ink) {
    const measured = measure(value, size, font);
    const fitted = Math.min(size, size * max / measured);
    if (fitted < 7) throw new Error("Fiscal value exceeds column width");
    text(value, x - Math.min(measured, max), top + size - fitted, fitted, font, color);
  }

  function bar(top: number, h = 0.65, color = rule, x = margin, end = right) {
    page.drawRectangle({ x, y: height - top - h, width: end - x, height: h, color });
  }

  function newPage() {
    page = pdf.addPage(pageSize);
    page.drawImage(logo, { x: margin, y: height - 61, ...logo.scaleToFit(logoWidth, logoHeight) });
    if (doc.test) text(both("sample"), margin, 70, 9, bold);
    aligned(title, right, 35, 20, bold);
    aligned(subtitle, right, 65, 12, bold);
    bar(99);
    bar(99, 2, accent, margin, margin + 41);
    y = pageTop;
  }

  function party(p: FiscalCustomer, label: string, x: number) {
    let top = y;
    text(label, x, top, 9, bold, grey, 236);
    top += compact ? 16 : 20;
    const put = (value: string, size = 10, font = regular) => {
      for (const line of wrap(value, 236, size, font)) {
        text(line, x, top, size, font);
        top += size + (compact ? 3 : 4);
      }
      top += compact ? 2 : 4;
    };
    put(p.name, 11, bold);
    if (p === doc.seller) put(doc.seller.address);
    else put(p.address === null ? p.country : p.address + " · " + p.country);
    if (p.registration) {
      const registration = frenchIssuer && p.country === "FR" ? "SIREN"
        : !frenchIssuer && p.country !== "BG" ? "Рег. №" : both("registration");
      put(registration + " " + p.registration);
    }
    if (p.vatId) put(both("vatId") + " " + p.vatId);
    if (top > bottom) throw new Error("Fiscal party exceeds page height");
    return top;
  }

  newPage();
  for (const [label, value, x, max] of [
    [both("issueDate"), date(doc.issuedAt), margin, 194],
    [both("taxPoint"), date(doc.taxPoint), 244, 212],
    [both("currency"), doc.currency.toUpperCase(), 466, right - 466],
  ] as const) {
    text(label, x, y, 9, regular, grey, max);
    text(value, x, y + 16, 11, bold);
  }
  bar(y + (compact ? 38 : 46));
  y += compact ? 49 : 65;
  y = Math.max(
    party(doc.seller, both("supplier"), margin),
    party(doc.customer, both("customer"), 315),
  ) + (compact ? 11 : 24);
  if (doc.original) {
    const reason = wrap(doc.original.reason, right - margin - 20, 10);
    const h = 44 + reason.length * 14;
    if (y + h > bottom) newPage();
    if (y + h > bottom) throw new Error("Credit reason exceeds page height");
    bar(y, h, paper);
    text(both("original") + "  " + primary.number + " " + doc.original.number + "   ·   " +
      date(doc.original.issuedAt), margin + 10, y + 10, 10, bold, ink, right - margin - 20);
    reason.forEach((line, i) => text(line, margin + 10, y + 29 + i * 14));
    y += h + (compact ? 10 : 18);
  }

  const columns = [
    ["quantity", 237, 34],
    ["unit", 304, 60],
    ["net", 368, 58],
    ["rate", 418, 44],
    ["vat", 475, 51],
    ["total", right - 7, 67],
  ] as const;
  function headings() {
    bar(y, headingHeight, paper);
    const top = y + (secondary ? 7 : 9);
    text(isService ? primary.service : itemLabel(mainLocale), margin + 7, top, 9, bold, ink, 149);
    if (secondary && translation)
      text(isService ? secondary.service : itemLabel(translation), margin + 7, y + 21, 8, regular, grey, 149);
    for (const [key, x, max] of columns) {
      aligned(primary[key], x, top, 9, bold, max);
      if (secondary) aligned(secondary[key], x, y + 21, 8, regular, max, grey);
    }
    y += headingHeight;
  }

  const breakdownHeight = groups.length > 1 ? groups.length * 18 + 34 : 0;
  const beforeTotals = compact ? 12 : 23;
  const afterTotals = compact ? 12 : 23;
  const lev = levEquivalent(doc);
  const equivalentHeight = 48;
  const summaryHeight = breakdownHeight + beforeTotals + 95 + afterTotals +
    (doc.euro ? equivalentHeight : 0) + (lev ? equivalentHeight : 0);
  const paragraphs = mentions.map((mention) => wrap(mention, right - margin, 9));
  const pad = compact ? 7 : 11;
  const leading = compact ? 13 : 14;
  let headerNeeded = true;
  function nextTablePage() {
    newPage();
    headerNeeded = true;
  }
  for (const [index, line] of doc.lines.entries()) {
    const lines = wrap(line.description + (line.unit ? " (" + line.unit + ")" : ""), 149, 9.5);
    if (line.discountNet) {
      const label = discountLabel(mainLocale) + (translation ? " / " + discountLabel(translation) : "");
      lines.push(...wrap(label + " " + amount(line.discountNet), 149, 9.5));
    }
    if (line.taxBasis) lines.push(...wrap(line.taxBasis, 149, 9.5));
    const period = [
      line.start === null ? "" : date(line.start),
      line.end === null ? "" : date(line.end - 1),
    ].filter(Boolean).join(" – ");
    const amounts = [
      String(line.quantity), amount(line.net + (line.discountNet ?? 0), line.quantity), amount(line.net),
      chargeVat ? String(line.rate).replace(".", decimal) + percent : "—",
      showVat ? amount(line.vat) : "—", amount(line.gross),
    ];
    const metadataHeight = period ? 17 : 0;
    const fullHeight = 2 * pad + leading * lines.length + metadataHeight;
    const capacity = bottom - pageTop - headingHeight;
    const last = index === doc.lines.length - 1;
    // Keep ordinary rows whole and carry only the final row with the totals when needed.
    const reserved = last && fullHeight + summaryHeight <= capacity ? summaryHeight : 0;
    if (fullHeight <= capacity && y + (headerNeeded ? headingHeight : 0) + fullHeight + reserved > bottom)
      nextTablePage();
    let offset = 0;
    while (offset < lines.length) {
      const remaining = lines.length - offset;
      const available = bottom - y - (headerNeeded ? headingHeight : 0) - 2 * pad;
      const final = remaining * leading + metadataHeight <= available;
      // Only a description longer than a full page may span sheets. Keep at least two lines
      // together on the continuation and print its amounts and service period exactly once.
      const count = final ? remaining : Math.min(remaining - 2, Math.floor(available / leading));
      if (!final && count < 2) {
        nextTablePage();
        continue;
      }
      if (headerNeeded) headings();
      headerNeeded = false;
      for (let i = 0; i < count; i++) text(lines[offset + i], margin + 7, y + pad + i * leading, 9.5);
      if (offset === 0) columns.forEach(([, x, max], i) => {
        aligned(amounts[i], x, y + pad, 9.5, i === 5 ? bold : regular, max);
      });
      if (final && period) text(period, margin + 7, y + pad + 3 + count * leading, 8.5, regular, grey);
      offset += count;
      y += 2 * pad + count * leading + (final ? metadataHeight : 0);
      bar(y);
      if (!final) nextTablePage();
    }
  }

  if (y + summaryHeight > bottom) newPage();
  if (breakdownHeight) {
    y += 8;
    text(both("rate"), margin + 7, y, 9, bold, grey, 145);
    aligned(both("taxBase"), 370, y, 9, bold, 205, grey);
    aligned(both("vat"), right - 7, y, 9, bold, right - 390, grey);
    y += 19;
    for (const group of groups) {
      text(String(group.rate).replace(".", decimal) + percent, margin + 7, y, 9);
      aligned(amount(group.net), 370, y, 9);
      aligned(amount(group.vat), right - 7, y, 9);
      y += 18;
    }
    bar(y);
    y += 7;
  }
  y += beforeTotals;
  const totalsX = 284;
  const labelSpace = right - 7 - totalsX - 10;
  if ((serviceRule && !basis) || doc.taxReason === "reverse_charge") {
    const explanation = doc.taxReason !== "reverse_charge" ? labels.outsideEU :
      serviceRule && !basis ? labels.reverseCharge : [primary.reverseCharge, ...(secondary ? [secondary.reverseCharge] : [])];
    explanation.forEach((line, i) => text(line, margin, y + 4 + i * 15, 9, i ? regular : bold, ink, totalsX - margin - 20));
  }
  const currency = doc.currency.toUpperCase();
  const suffix = doc.euro || lev ? " " + currency : "";
  const vatAmount = (cents: number, unit: string) => showVat ? amount(cents) + unit : "—";
  text(both("taxBase"), totalsX, y + 4, 10, regular, ink, labelSpace - 90);
  aligned(amount(doc.net) + suffix, right - 7, y + 4, 10, regular, 90);
  text(both("vat"), totalsX, y + 28, 10, regular, ink, labelSpace - 90);
  aligned(vatAmount(doc.vat, suffix), right - 7, y + 28, 10, regular, 90);
  bar(y + 54, 41, paper, totalsX - 10);
  bar(y + 54, 1.5, accent, totalsX - 10);
  const total = amount(doc.gross) + " " + currency;
  const amountWidth = Math.min(148, bold.widthOfTextAtSize(total, 14));
  text(both("grandTotal"), totalsX, y + 68, 11, bold, ink, labelSpace - amountWidth);
  aligned(total, right - 7, y + 65, 14, bold, 148);
  y += 95;
  function equivalent(values: { net: number; vat: number }, unit: string, rateLabel: string) {
    text(rateLabel, margin, y + 12, 9, regular, grey, totalsX - margin - 20);
    text(both("taxBase"), totalsX, y + 12, 9, regular, grey, labelSpace - 90);
    aligned(amount(values.net) + unit, right - 7, y + 12, 9, regular, 90);
    text(both("vat"), totalsX, y + 30, 9, regular, grey, labelSpace - 90);
    aligned(vatAmount(values.vat, unit), right - 7, y + 30, 9, regular, 90);
    y += equivalentHeight;
  }
  if (doc.euro) {
    const { rate } = doc.euro;
    equivalent(doc.euro, " EUR", "ECB · " + rate.date + " · 1 EUR = " +
      rate.unitsPerEuro.replace(".", decimal) + " " + rate.currency.toUpperCase());
  }
  if (lev) equivalent(lev, " BGN", "1 EUR = " + levPerEuro.replace(".", decimal) + " BGN");
  y += afterTotals;
  const paragraphGap = compact ? 2 : 4;
  const lineHeight = compact ? 12 : 13;
  for (const [index, lines] of paragraphs.entries()) {
    // Keep the last two short notices together to avoid a lone line on the next page.
    const tail = index === paragraphs.length - 2 ? paragraphs[index + 1].length * lineHeight + paragraphGap : 0;
    const needed = lines.length * lineHeight + tail;
    if (y + needed > bottom && needed <= bottom - pageTop) newPage();
    for (const line of lines) {
      if (y + lineHeight > bottom) newPage();
      text(line, margin, y, 9, regular, grey);
      y += lineHeight;
    }
    y += paragraphGap;
  }
  const pages = pdf.getPages();
  for (const [index, sheet] of pages.entries()) {
    page = sheet;
    bar(height - 58);
    text(brand.footer, margin, height - 43, 9, bold, grey, right - margin - 230);
    aligned(number + "     ·     " + (index + 1) + " / " + pages.length,
      right, height - 43, 9, regular, 220, grey);
  }
  return pdf.save({ objectsPerTick: Infinity, updateFieldAppearances: false });
}
