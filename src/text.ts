import "regenerator-runtime/runtime.js";
import fontkit, { type GlyphRun } from "#fontkit";
import {
  beginText, decodeFromBase64, endMarkedContent, endText, PDFHexString, PDFName, PDFOperator,
  PDFOperatorNames, popGraphicsState, pushGraphicsState, setFillingColor, setFontAndSize, setTextMatrix,
  showText, type Color, type PDFDocument, type PDFFont, type PDFPage,
} from "pdf-lib";
import { translationLanguage } from "./format.js";
import type { DocumentLanguage, FiscalBrand } from "./model.js";

const scripts = {
  ar: /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/u,
  hi: /[\u0900-\u097f]/u,
  bn: /[\u0980-\u09ff]/u,
  ko: /\p{Script=Hangul}/u,
  ja: /[\u3000-\u30ff\uf900-\ufaff\uff00-\uffef\p{Script=Han}]/u,
};
const patterns = Object.values(scripts).map(pattern => pattern.source);
const script = new RegExp(patterns.join("|"), "u");
const runs = new RegExp("(" + patterns.map(p => p + "+(?: +" + p + "+)*").join("|") + ")", "gu");

export async function documentText(pdf: PDFDocument, brand: FiscalBrand, language: DocumentLanguage,
  content: (string | null | undefined)[]) {
  pdf.registerFontkit(fontkit);
  const [regular, bold] = await Promise.all(brand.fonts.map((data, index) => pdf.embedFont(data, {
    subset: true,
    customName: index ? "Inter-Bold" : "Inter-Regular",
    features: { liga: false, calt: false },
  })));
  const code = translationLanguage(language);
  async function embed(key: string, data: string) {
    const bytes = decodeFromBase64(data);
    const face = fontkit.create(bytes);
    const font = await pdf.embedFont(bytes, { subset: true, customName: "InvoiceSans-" + key });
    return { face, font, keys: new Map<PDFPage, PDFName>() };
  }

  const fonts: Awaited<ReturnType<typeof embed>>[] = [];
  if (code && brand.scripts?.[code]) fonts.push(await embed(code, brand.scripts[code]));
  const text = content.join(" ").normalize("NFC");
  for (const key of ["ar", "hi", "bn", "ko", "ja", "zh"] as const) {
    const pattern = scripts[key === "zh" ? "ja" : key];
    if ((key === code && brand.scripts?.[key]) || !pattern.test(text)) continue;
    const missing = Array.from(text).some(c => pattern.test(c) &&
      !fonts.some(({ face }) => face.hasGlyphForCodePoint(c.codePointAt(0)!)));
    if (!missing) continue;
    const data = brand.scripts?.[key] ?? await brand.loadScript?.(key);
    if (data) fonts.push(await embed(key, data));
  }
  const supported = new Set(regular.getCharacterSet());
  const cache = new Map<string, Awaited<ReturnType<typeof embed>> & { run: GlyphRun }>();

  function layout(value: string) {
    const cached = cache.get(value);
    if (cached) return cached;
    for (const font of fonts) {
      const run = font.face.layout(value);
      if (run.glyphs.some(glyph => !glyph.id)) continue;
      const result = { ...font, run };
      cache.set(value, result);
      return result;
    }
    throw new Error("Missing or unsupported fiscal text");
  }

  function parts(value: string) {
    return value.split(runs).flatMap(part => {
      if (!scripts.ja.test(part) || fonts.some(({ face }) =>
        Array.from(part).every(c => face.hasGlyphForCodePoint(c.codePointAt(0)!)))) return [part];
      return Array.from(part);
    });
  }

  function regularWidth(value: string, size: number, font: PDFFont) {
    for (const c of value) {
      if (!supported.has(c.codePointAt(0)!)) throw new Error("Missing or unsupported fiscal text");
    }
    return font.widthOfTextAtSize(value, size);
  }

  function measure(value: string, size: number, font: PDFFont) {
    let width = 0;
    for (const part of parts(value)) {
      if (!part) continue;
      if (script.test(part)) {
        const { run, face } = layout(part);
        width += run.positions.reduce((sum, p) => sum + p.xAdvance, 0) * size / face.unitsPerEm;
      } else {
        width += regularWidth(part, size, font);
      }
    }
    return width;
  }

  function draw(page: PDFPage, value: string, x: number, y: number, size: number, font: PDFFont, color: Color) {
    for (const part of parts(value)) {
      if (!part) continue;
      if (!script.test(part)) {
        const width = regularWidth(part, size, font);
        page.drawText(part, { x, y, size, font, color });
        x += width;
        continue;
      }
      const { run, face, font: fallback, keys } = layout(part);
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
