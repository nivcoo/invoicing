import type { PDFPage } from "pdf-lib";
import { logoSize } from "./brand.js";
import type { DocumentFormat, FiscalBrand } from "./model.js";

export const margin = 40;

interface Heading {
  title: string;
  subtitle: string;
  number: string;
  sample?: string;
  subject: string;
  author: string;
  locale: string;
  timestamp: number;
  content: (string | null | undefined)[];
}

export async function documentLayout(brand: FiscalBrand, format: DocumentFormat, heading: Heading) {
  const [{ PDFDocument, PageSizes, rgb }, { documentText }] = await Promise.all([
    import("pdf-lib"), import("./text.js"),
  ]);
  function colorFromHex(hex: string) {
    const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return rgb(channel(1), channel(3), channel(5));
  }
  const pageSize = PageSizes[format.pageSize];
  const [width, height] = pageSize;
  const right = width - margin;
  const bottom = height - 72;
  const accent = colorFromHex(format.accent);
  const ink = colorFromHex(format.ink ?? "#202127");
  const grey = colorFromHex(format.muted ?? "#545761");
  const rule = colorFromHex(format.rule ?? "#d9d6d1");
  const paper = colorFromHex(format.paper ?? "#f9f8f5");
  const { logoWidth, logoHeight } = logoSize(brand);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle((heading.sample ? "TEST • " : "") + heading.subject);
  pdf.setAuthor(heading.author);
  pdf.setCreator(brand.name);
  pdf.setLanguage(heading.locale);
  pdf.setCreationDate(new Date(heading.timestamp * 1000));
  const { regular, bold, measure, draw } = await documentText(pdf, brand, format.language, heading.content);
  const logo = await pdf.embedPng(brand.wordmark);
  let page: PDFPage;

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

  function addPage() {
    page = pdf.addPage(pageSize);
    page.drawImage(logo, { x: margin, y: height - 61, ...logo.scaleToFit(logoWidth, logoHeight) });
    if (heading.sample) text(heading.sample, margin, 70, 9, bold);
    aligned(heading.title, right, 35, 20, bold);
    aligned(heading.subtitle, right, 65, 12, bold);
    bar(99);
    bar(99, 2, accent, margin, margin + 41);
  }

  function save() {
    const pages = pdf.getPages();
    for (const [index, sheet] of pages.entries()) {
      page = sheet;
      bar(height - 58);
      text(brand.footer, margin, height - 43, 9, bold, grey, right - margin - 230);
      aligned(heading.number + "     ·     " + (index + 1) + " / " + pages.length,
        right, height - 43, 9, regular, 220, grey);
    }
    return pdf.save({ objectsPerTick: Infinity, updateFieldAppearances: false });
  }

  return { right, bottom, accent, ink, grey, paper, regular, bold, wrap, text, aligned, bar, addPage, save };
}
