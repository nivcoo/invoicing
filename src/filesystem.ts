import { isInvoiceNumber } from "../numbering.mjs";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { FiscalArchive } from "./config.js";

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyCopy(path: string, length: number, sha256: string) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size !== length) throw new Error("Fiscal archive conflict");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await file.stat();
    if (opened.dev !== entry.dev || opened.ino !== entry.ino || digest(await file.readFile()) !== sha256)
      throw new Error("Fiscal archive conflict");
  } finally {
    await file.close();
  }
}

export function filesystemArchive(directory: string, country = "BG"): FiscalArchive {
  if (!directory.trim()) throw new Error("Missing fiscal archive directory");
  const root = resolve(directory);
  return {
    async store(number, pdf, sha256) {
      if (!isInvoiceNumber(country, number)) throw new Error("Invalid fiscal document number");
      const bytes = Uint8Array.from(pdf);
      if (!bytes.length || digest(bytes) !== sha256) throw new Error("Fiscal PDF integrity failure");
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw new Error("Invalid fiscal archive directory");
      const destination = join(root, number + ".pdf");
      const temporary = join(root, "." + randomUUID() + ".tmp");
      const file = await open(temporary, "wx", 0o600);
      try {
        try {
          await file.writeFile(bytes);
          await file.sync();
        } finally {
          await file.close();
        }
        try {
          await link(temporary, destination);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
          await verifyCopy(destination, bytes.length, sha256);
        }
      } finally {
        await unlink(temporary);
      }
    },
  };
}
