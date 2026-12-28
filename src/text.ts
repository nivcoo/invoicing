import "regenerator-runtime/runtime.js";
import fontkit, { type GlyphRun } from "#fontkit";
import {
  beginText, decodeFromBase64, endMarkedContent, endText, PDFHexString, PDFName, PDFOperator,
  PDFOperatorNames, popGraphicsState, pushGraphicsState, setFillingColor, setFontAndSize, setTextMatrix,
  showText, type Color, type PDFDocument, type PDFFont, type PDFPage,
} from "pdf-lib";
import { translationLanguage } from "./format.js";
import type { DocumentLanguage, FiscalBrand } from "./model.js";

const script = /(?:[\u0600-\u06ff]|[\u0900-\u09ff]|[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef])/u;
const runs = new RegExp("(" + script.source + "+(?: +" + script.source + "+)*)", "gu");

export async function documentText(pdf: PDFDocument, brand: FiscalBrand, language: DocumentLanguage) {
  pdf.registerFontkit(fontkit);
  const [regular, bold] = await Promise.all(brand.fonts.map((data, index) => pdf.embedFont(data, {
    subset: true,
    customName: index ? "Inter-Bold" : "Inter-Regular",
    features: { liga: false, calt: false },
  })));
  const code = translationLanguage(language);
  const data = code && brand.scripts?.[code];
  const face = data ? fontkit.create(decodeFromBase64(data)) : null;
  const fallback = data ? await pdf.embedFont(data, { subset: true, customName: "InvoiceSans-" + code }) : null;
  const supported = new Set(regular.getCharacterSet());
  const keys = new Map<PDFPage, PDFName>();
  const cache = new Map<string, GlyphRun>();

  function layout(value: string) {
    const cached = cache.get(value);
    if (cached) return cached;
    if (!face) throw new Error("Missing or unsupported fiscal text");
    const run = face.layout(value);
    if (run.glyphs.some((glyph) => !glyph.id)) throw new Error("Missing or unsupported fiscal text");
    cache.set(value, run);
    return run;
  }

  function regularWidth(value: string, size: number, font: PDFFont) {
    for (const c of value) {
      if (!supported.has(c.codePointAt(0)!)) throw new Error("Missing or unsupported fiscal text");
    }
    return font.widthOfTextAtSize(value, size);
  }

  function measure(value: string, size: number, font: PDFFont) {
    let width = 0;
    for (const part of value.split(runs)) {
      if (!part) continue;
      if (script.test(part)) {
        const run = layout(part);
        width += run.positions.reduce((sum, p) => sum + p.xAdvance, 0) * size / face!.unitsPerEm;
      } else {
        width += regularWidth(part, size, font);
      }
    }
    return width;
  }

  function draw(page: PDFPage, value: string, x: number, y: number, size: number, font: PDFFont, color: Color) {
    for (const part of value.split(runs)) {
      if (!part) continue;
      if (!script.test(part)) {
        const width = regularWidth(part, size, font);
        page.drawText(part, { x, y, size, font, color });
        x += width;
        continue;
      }
      if (!face || !fallback) throw new Error("Missing or unsupported fiscal text");
      const run = layout(part);
      const encoded = fallback.encodeText(part).asString();
      if (encoded.length !== run.positions.length * 4) throw new Error("Invalid fiscal text encoding");
      const key = keys.get(page) ?? page.node.newFontDictionary(fallback.name, fallback.ref);
      keys.set(page, key);
      // pdf-lib encodes shaped glyphs, but drawText discards their offsets and advances.
      // Keep logical Unicode for copy/paste while drawing the shaped glyphs in visual order.
      page.pushOperators(
        pushGraphicsState(), setFillingColor(color),
        PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
          PDFName.of("Span"), pdf.context.obj({ ActualText: PDFHexString.fromText(part) }).toString(),
        ]), beginText(), setFontAndSize(key, size),
      );
      const scale = size / face.unitsPerEm;
      run.positions.forEach((p, index) => {
        page.pushOperators(
          setTextMatrix(1, 0, 0, 1, x + p.xOffset * scale, y + p.yOffset * scale),
          showText(PDFHexString.of(encoded.slice(index * 4, index * 4 + 4))),
        );
        x += p.xAdvance * scale;
      });
      page.pushOperators(endText(), endMarkedContent(), popGraphicsState());
    }
  }

  return { regular, bold, measure, draw };
}
