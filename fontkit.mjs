import { mkdir, readFile, writeFile } from "node:fs/promises";

const source = new URL(import.meta.resolve("@pdf-lib/fontkit/dist/fontkit.es.js"));
const fontkit = await readFile(source, "utf8");
const shortOffsets = "this.offsets[this.offsets.length - 1] > 0xffff";
const needsLongOffsets = "this.offsets.some(offset => offset > 0xffff || offset % 2 !== 0)";
if (fontkit.split(shortOffsets).length !== 2) throw new Error("Unexpected Fontkit loca encoder");

await mkdir("dist", { recursive: true });
await writeFile("dist/fontkit.js", fontkit.replace(shortOffsets, needsLongOffsets));
