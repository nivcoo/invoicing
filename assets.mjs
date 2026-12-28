import { readFile, writeFile } from "node:fs/promises";
import { Resvg } from "@resvg/resvg-js";

const scriptsAvailable = ["zh", "ja", "ko", "ar", "hi", "bn"];

export async function pdfAssets(brandSvg, languages = scriptsAvailable) {
  const fonts = await Promise.all(["400Regular", "700Bold"].map(async (weight) => {
    const file = "@expo-google-fonts/inter/" + weight + "/Inter_" + weight + ".ttf";
    return readFile(new URL(import.meta.resolve(file)), "base64");
  }));
  const requested = new Set(languages.map((code) => code.toLowerCase().split(/[-_]/)[0]));
  const scripts = Object.fromEntries(await Promise.all(
    scriptsAvailable.filter((code) => requested.has(code)).map(async (code) => [
      code, await readFile(new URL("./fonts/" + code + ".ttf", import.meta.url), "base64"),
    ]),
  ));
  return { fonts, scripts, wordmark: new Resvg(brandSvg).render().asPng().toString("base64") };
}

export async function pdfAssetSource(brandSvg, languages) {
  const { fonts, scripts, wordmark } = await pdfAssets(brandSvg, languages);
  const fontLicense = await readFile(new URL(import.meta.resolve("@expo-google-fonts/inter/LICENSE_FONT")), "utf8");
  const scriptLicense = Object.keys(scripts).length ? await readFile(new URL("./fonts/OFL.txt", import.meta.url), "utf8") : "";
  return "/*!\n" + fontLicense + "\n" + scriptLicense + "\n*/\nexport const pdfFonts = " + JSON.stringify(fonts) + " as const;\n" +
    "export const pdfScripts = " + JSON.stringify(scripts) + " as const;\n" +
    "export const pdfWordmark = " + JSON.stringify(wordmark) + ";\n";
}

export async function buildPdfAssets(brandSvg, target, languages) {
  await writeFile(target, await pdfAssetSource(brandSvg, languages));
}
