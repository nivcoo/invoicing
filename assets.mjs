import { readFile, writeFile } from "node:fs/promises";

const scriptsAvailable = ["zh", "ja", "ko", "ar", "hi", "bn"];
const fontsDirectory = new URL(import.meta.invoicingRuntime ? "../fonts/" : "./fonts/", import.meta.url);
const pngSignature = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
let renderer;

async function loadRenderer() {
  const { Resvg, initWasm } = await import("@resvg/resvg-wasm");
  const wasm = import.meta.invoicingRuntime ? new URL("./resvg.wasm", import.meta.url)
    : new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"));
  await initWasm(await readFile(wasm));
  return Resvg;
}

async function wordmarkPng(logo, fonts) {
  if (logo instanceof Uint8Array) {
    const png = Buffer.from(logo.buffer, logo.byteOffset, logo.byteLength);
    if (png.length < 45 || !png.subarray(0, pngSignature.length).equals(pngSignature) ||
        !png.readUInt32BE(16) || !png.readUInt32BE(20) || png.subarray(-8, -4).toString("ascii") !== "IEND")
      throw new Error("Invalid PNG wordmark");
    return png;
  }
  if (typeof logo !== "string" || !logo.trim()) throw new Error("Expected an SVG string or PNG bytes");
  const Resvg = await (renderer ??= loadRenderer());
  const svg = new Resvg(logo, { font: { fontBuffers: fonts, defaultFontFamily: "Inter" } });
  let image;
  try {
    image = svg.render();
    return Buffer.from(image.asPng());
  } finally {
    image?.free();
    svg.free();
  }
}

export async function scriptFont(code) {
  if (!scriptsAvailable.includes(code)) return;
  return readFile(new URL(code + ".ttf", fontsDirectory), "base64");
}

export async function pdfAssets(logo, languages = scriptsAvailable) {
  const fonts = await Promise.all(["Inter-Regular.ttf", "Inter-Bold.ttf"].map(name => readFile(new URL(name, fontsDirectory))));
  const requested = new Set(languages.map((code) => code.toLowerCase().split(/[-_]/)[0]));
  const scripts = Object.fromEntries(await Promise.all(
    scriptsAvailable.filter((code) => requested.has(code)).map(async (code) => [
      code, await scriptFont(code),
    ]),
  ));
  const png = await wordmarkPng(logo, fonts);
  return { fonts: fonts.map(font => font.toString("base64")), scripts, wordmark: png.toString("base64") };
}

export async function pdfAssetSource(logo, languages) {
  const { fonts, scripts, wordmark } = await pdfAssets(logo, languages);
  const fontLicense = await readFile(new URL("Inter-OFL.txt", fontsDirectory), "utf8");
  const scriptLicense = Object.keys(scripts).length ? await readFile(new URL("OFL.txt", fontsDirectory), "utf8") : "";
  return "/*!\n" + fontLicense + "\n" + scriptLicense + "\n*/\nexport const pdfFonts = " + JSON.stringify(fonts) + " as const;\n" +
    "export const pdfScripts = " + JSON.stringify(scripts) + " as const;\n" +
    "export const pdfWordmark = " + JSON.stringify(wordmark) + ";\n";
}

export async function buildPdfAssets(logo, target, languages) {
  await writeFile(target, await pdfAssetSource(logo, languages));
}
