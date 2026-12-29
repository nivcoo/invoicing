import type { FiscalDocument } from "./model.js";

const euroAdoption = Date.parse("2026-01-01T00:00:00+02:00") / 1000;
export const levPerEuro = "1.95583";

export function levEquivalent(doc: FiscalDocument) {
  if (doc.seller.country !== "BG" || doc.issuedAt >= euroAdoption) return null;
  const [whole, fraction = ""] = (doc.euro?.rate.unitsPerEuro ?? "1").split(".");
  const multiplier = BigInt(levPerEuro.replace(".", "")) * 10n ** BigInt(fraction.length);
  const divisor = 100_000n * BigInt(whole + fraction);

  function convert(amount: number) {
    const rounded = (BigInt(Math.abs(amount)) * multiplier + divisor / 2n) / divisor;
    const result = Number(amount < 0 ? -rounded : rounded);
    if (!Number.isSafeInteger(result)) throw new Error("BGN amount exceeds the safe integer range");
    return result;
  }

  return { net: convert(doc.net), vat: convert(doc.vat) };
}
