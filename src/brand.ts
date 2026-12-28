import { createHash } from "node:crypto";
import type { FiscalBrand, FiscalDocument } from "./model.js";

export function logoSize({ logoWidth = 108, logoHeight = 22 }: FiscalBrand) {
  if (!Number.isFinite(logoWidth) || !Number.isFinite(logoHeight) ||
      logoWidth < 1 || logoWidth > 180 || logoHeight < 1 || logoHeight > 34)
    throw new Error("Invalid fiscal logo dimensions");
  return { logoWidth, logoHeight };
}

function logoHash(brand: FiscalBrand) {
  return createHash("sha256").update(brand.wordmark, "base64").digest("hex");
}

export function brandSnapshot(brand: FiscalBrand) {
  const { key, name, footer } = brand;
  if (key !== undefined && (typeof key !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(key)))
    throw new Error("Invalid fiscal brand");
  return { ...(key ? { key } : {}), name, footer, ...logoSize(brand), logoSha256: logoHash(brand) };
}

export function documentBrand(doc: FiscalDocument, brand: FiscalBrand) {
  if (!doc.brand) return brand;
  if (doc.brand.key !== brand.key || doc.brand.logoSha256 !== logoHash(brand))
    throw new Error("Fiscal brand mismatch");
  return { ...brand, ...doc.brand };
}
