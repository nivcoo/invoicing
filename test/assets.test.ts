import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pdfAssets, pdfAssetSource } from "../assets.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="24"><text x="1" y="16">Test</text></svg>';

test("parallel SVG renders share the renderer and PNG inputs retain the original bytes", async () => {
  const [first, second] = await Promise.all([pdfAssets(svg, ["ja-JP"]), pdfAssets(svg, [])]);
  assert.equal(first.wordmark, second.wordmark);
  assert.deepEqual(Object.keys(first.scripts), ["ja"]);
  const png = Buffer.from(first.wordmark, "base64");
  assert.equal(png.readUInt32BE(16), 72);
  assert.equal(png.readUInt32BE(20), 24);
  const view = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual(await pdfAssets(view, []), second);
  await assert.rejects(pdfAssets(view.subarray(0, -1), []), /PNG/);
  await assert.rejects(pdfAssets(Buffer.from(svg), []), /PNG/);
  const source = await pdfAssetSource(view, ["ja"]);
  assert.match(source, /The Inter Project Authors/);
  assert.match(source, /The Noto Project Authors/);
});

test("the portable CLI reads schemas and issues invoices without node_modules or a native SVG renderer", async t => {
  const directory = await mkdtemp(join(tmpdir(), "invoicing-runtime-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const copy = (name: string) => copyFile(new URL("../" + name, import.meta.url), join(directory, name));
  await mkdir(join(directory, "runtime"));
  await mkdir(join(directory, "fonts"));
  await Promise.all(["runtime/invoicing.mjs", "schema.sql", "mysql.sql", "fonts/Inter-Regular.ttf", "fonts/Inter-Bold.ttf"].map(copy));
  const config = {
    test: true, provider: "demo", firstNumber: 1,
    seller: { name: "Example", address: "Sofia", country: "BG", registration: "000000000", vatId: "BG000000000" },
  };
  function run(command: string, input: object = {}) {
    return JSON.parse(execFileSync(process.execPath, ["runtime/invoicing.mjs", command], {
      input: JSON.stringify({ config, ...input }), cwd: directory, encoding: "utf8", stdio: "pipe",
      env: { ...process.env, NODE_PATH: "", INVOICING_DATABASE_URL: join(directory, "ledger.sqlite") },
    }));
  }
  for (const driver of ["sqlite", "mysql", "mariadb"]) {
    const schema = run("schema", { driver });
    assert.match(schema.statements.join("\n"), /CREATE TABLE fiscal_documents/);
    assert.match(schema.seed.sql, /INSERT INTO fiscal_series/);
  }
  assert.equal(run("init").ok, true);
  const issue = (invoiceRef: string, logo: object) => run("invoice", {
    config: { ...config, brand: { name: "Example", footer: "Example", ...logo } },
    invoiceRef, accountId: "buyer", eventRef: invoiceRef, taxPoint: 1767225600, currency: "eur", taxReason: "standard",
    customer: { name: "Buyer", address: "Sofia", country: "BG" },
    lines: [{ kind: "services", description: "Setup", quantity: 1, unitNet: 1000, rate: 20 }],
  });
  const { wordmark } = await pdfAssets(svg, []);
  assert.equal(issue("sale-1", { png: wordmark }).number, "0000000001");
  await copy("runtime/resvg.wasm");
  assert.equal(issue("sale-2", { svg }).number, "0000000002");
});
