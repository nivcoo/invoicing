import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { build } from "esbuild";

const outfile = "runtime/invoicing.mjs";
const { metafile, outputFiles } = await build({
  entryPoints: ["dist/cli.js"],
  outfile,
  platform: "node",
  target: "node22.18",
  format: "esm",
  bundle: true,
  minify: true,
  define: { "import.meta.invoicingRuntime": "true" },
  banner: { js: "const require = process.getBuiltinModule;" },
  legalComments: "external",
  metafile: true,
  write: false,
});

const output = metafile.outputs[outfile];
for (const dependency of output.imports) {
  if (!isBuiltin(dependency.path) && dependency.path !== "cardinal")
    throw new Error("Unbundled dependency: " + dependency.path);
}

const packages = new Set();
for (const file of Object.keys(output.inputs)) {
  const directory = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (directory) packages.add(directory[1]);
}
const notices = [];
for (const directory of packages) {
  const { name, version } = JSON.parse(await readFile(directory + "/package.json", "utf8"));
  const title = name + " " + version;
  if (name === "@resvg/resvg-wasm") {
    notices.push([
      title, "Copyright (c) 2021-present, yisibl(一丝)",
      "Source code available at https://github.com/yisibl/resvg-js/tree/v" + version,
      await readFile("resvg.LICENSE", "utf8"),
    ].join("\n"));
    continue;
  }
  const license = (await readdir(directory)).find(file => /^license(?:\.md|\.txt)?$/i.test(file));
  if (!license) throw new Error("Missing license for " + title);
  notices.push(title + "\n\n" + await readFile(directory + "/" + license, "utf8"));
}

const fontkit = JSON.parse(await readFile("node_modules/@pdf-lib/fontkit/package.json", "utf8"));
notices.push([
  fontkit.name + " " + fontkit.version + " (modified TrueType glyph offsets)",
  "String decoder copyright Joyent, Inc. and other Node contributors (MIT).",
  "Unicode processing copyright (c) 2012 Niklas von Hertzen (MIT).",
  "Brotli copyright 2013 Google Inc. All Rights Reserved. Apache License 2.0, reproduced under long.",
  await readFile("fontkit.LICENSE", "utf8"),
].join("\n"));
notices.push(outputFiles.find(file => file.path.endsWith(".LEGAL.txt")).text);
const credits = notices.sort().map(text => text.trim().replace(/[ \t]+$/gm, "").replaceAll("\r\n", "\n"));

await mkdir("runtime", { recursive: true });
await writeFile(outfile, outputFiles.find(file => file.path.endsWith(".mjs")).contents);
await writeFile("runtime/THIRD-PARTY-NOTICES.txt", credits.join("\n\n") + "\n");
await copyFile(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")), "runtime/resvg.wasm");
