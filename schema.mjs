import { readFile } from "node:fs/promises";

import { invoiceSeries } from "./numbering.mjs";

export async function invoiceSchema(firstNumber, country = "BG", numbering) {
  const { lastNumber, lead, minDigits } = invoiceSeries(country, firstNumber, numbering);
  const sql = await readFile(new URL(import.meta.invoicingRuntime ? "../schema.sql" : "./schema.sql", import.meta.url), "utf8");
  // Only validated alphanumerics, hyphens and integers enter these SQL expressions.
  const label = (field) => (lead ? "'" + lead + "' || " : "") + (String(firstNumber).length >= minDigits
    ? "CAST(" + field + " AS TEXT)" : "printf('%0" + minDigits + "d'," + field + ")");
  return sql.replaceAll("{{first}}", String(firstNumber)).replaceAll("{{previous}}", String(firstNumber - 1))
    .replaceAll("{{last}}", String(lastNumber)).replaceAll("{{number}}", label("number"))
    .replaceAll("{{original}}", label("original_number"));
}

export async function stripeSchema() {
  return readFile(new URL(import.meta.invoicingRuntime ? "../stripe.sql" : "./stripe.sql", import.meta.url), "utf8");
}
