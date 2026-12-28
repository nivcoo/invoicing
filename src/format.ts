import { translationLanguages, type DocumentFormat, type DocumentLanguage, type TranslationLanguage } from "./model.js";

export const defaultFormat: Readonly<DocumentFormat> = Object.freeze({
  language: "bg-en", pageSize: "A4", dateFormat: "dmy", accent: "#f97316",
});

export function translationLanguage(language: DocumentLanguage): TranslationLanguage | null {
  return language === "fr" ? null : language.slice(3) as TranslationLanguage;
}

export function languageFor(country: string, preferred?: string | null): DocumentLanguage {
  const code = preferred?.trim().toLowerCase().split(/[-_]/)[0];
  if (country === "FR" && (!code || code === "fr")) return "fr";
  const language = translationLanguages.find((item) => item === code) ?? "en";
  if (country === "BG") return `bg-${language}`;
  if (country !== "FR") throw new Error("Unsupported issuer country");
  return language === "fr" ? "fr" : `fr-${language}`;
}

export function documentFormat(country: string, options?: Partial<DocumentFormat>): DocumentFormat {
  const format = { ...defaultFormat, language: languageFor(country), ...options };
  if (typeof format.language !== "string" ||
      languageFor(country, translationLanguage(format.language)) !== format.language ||
      !["A4", "Letter"].includes(format.pageSize) || !["dmy", "iso"].includes(format.dateFormat) ||
      ![format.accent, format.ink, format.muted, format.rule, format.paper]
        .every((color, i) => (i > 0 && color === undefined) || (typeof color === "string" && /^#[a-fA-F0-9]{6}$/.test(color))))
    throw new Error("Invalid fiscal document format");
  return format;
}
