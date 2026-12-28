import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { filesystemArchive } from "../src/filesystem.js";

const number = "3000000001";
const pdf = Buffer.from("%PDF-1.7\nExample A\n%%EOF");
const other = Buffer.from("%PDF-1.7\nExample B\n%%EOF");

function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fixture(t: TestContext) {
  const tmp = await mkdtempDisposable(join(tmpdir(), "invoicing-"));
  t.after(() => tmp.remove());
  const directory = join(tmp.path, "archive");
  return { directory, path: join(directory, number + ".pdf"), archive: filesystemArchive(directory) };
}

test("the filesystem archive creates a private directory and accepts concurrent retries with identical bytes", async (t) => {
  const { directory, path, archive } = await fixture(t);
  const input = Buffer.from(pdf);
  const initial = archive.store(number, input, hash(input));
  input.fill(0);
  await Promise.all([initial, ...Array.from({ length: 5 }, () => archive.store(number, pdf, hash(pdf)))]);
  await filesystemArchive(directory).store(number, pdf, hash(pdf));
  assert.deepEqual(await readFile(path), pdf);
  assert.deepEqual(await readdir(directory), [number + ".pdf"]);
});

test("simultaneous different PDFs never overwrite the first complete copy", async (t) => {
  const { directory, path, archive } = await fixture(t);
  const inputs = [pdf, other];
  const results = await Promise.allSettled(inputs.map((data) => archive.store(number, data, hash(data))));
  const winner = results.findIndex((result) => result.status === "fulfilled");
  assert.ok(winner >= 0);
  const conflict = results[1 - winner];
  assert.equal(conflict.status, "rejected");
  assert.match(conflict.reason.message, /Fiscal archive conflict/);
  assert.deepEqual(await readFile(path), inputs[winner]);
  assert.deepEqual(await readdir(directory), [number + ".pdf"]);
});

test("invalid paths and digests are rejected before writing and corrupted archives are preserved for review", async (t) => {
  const { directory, path, archive } = await fixture(t);
  assert.throws(() => filesystemArchive(" "), /directory/);
  for (const invalid of ["../1234567", "..\\1234567", "123", "3000000001.pdf", "3000000000:1"])
    await assert.rejects(archive.store(invalid, pdf, hash(pdf)), /number/);
  await assert.rejects(archive.store(number, pdf, hash(other)), /integrity/);
  await mkdir(directory);
  await writeFile(path, other);
  await assert.rejects(archive.store(number, pdf, hash(pdf)), /archive conflict/);
  assert.deepEqual(await readFile(path), other);
  assert.deepEqual(await readdir(directory), [number + ".pdf"]);
});

test("a directory link cannot redirect a fiscal archive", async (t) => {
  const { directory, archive } = await fixture(t);
  const elsewhere = join(directory, "..", "elsewhere");
  await mkdir(elsewhere);
  try {
    await symlink(elsewhere, directory, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (process.platform === "win32" && error instanceof Error && "code" in error && error.code === "EPERM")
      return t.skip("Windows denied creation of the temporary directory junction");
    throw error;
  }
  await assert.rejects(archive.store(number, pdf, hash(pdf)), /directory/);
  assert.deepEqual(await readdir(elsewhere), []);
});
