import { operationKind, type FiscalDocument, type OptionalInvoiceField } from "./model.js";

const eu = new Set("AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(" "));

export function isEuCountry(country: string): boolean {
  return eu.has(country);
}

function isBasis(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

// The issuer supplies tax eligibility and legal grounds. Never infer a reduced rate from an item name.
export function documentTaxes(doc: FiscalDocument, allowMissing: readonly OptionalInvoiceField[] = []) {
  const { taxReason, taxBasis, seller } = doc;
  const french = seller.country === "FR";
  const standard = taxReason === "standard";
  const franchise = taxReason === "franchise";
  const rates = french ? [20, 10, 5.5, 2.1] : [20, 9];
  const consumer = doc.euConsumerVat;
  if (consumer !== undefined && (!consumer || !standard || seller.country !== "BG" ||
      doc.customer.vatId || doc.customer.country === "BG" || !isEuCountry(doc.customer.country) ||
      operationKind(doc.lines) !== "services" ||
      (consumer.scheme === "small_seller" ? consumer.country !== "BG" :
        consumer.scheme !== "oss" || consumer.country !== doc.customer.country)))
    throw new Error("Invalid EU consumer VAT jurisdiction");
  const serviceRule = !french && operationKind(doc.lines) === "services" &&
    (taxReason === "reverse_charge" || taxReason === "outside_eu");
  const untaxed = taxReason === "untaxed" && seller.country === "BG" && allowMissing.includes("taxBasis") &&
    taxBasis === undefined && !doc.lines.some(line => line.taxBasis !== undefined);
  if ((!untaxed && !["standard", "reverse_charge", "outside_eu", "zero_rate", "exempt", "franchise"].includes(taxReason)) ||
      (!seller.vatId && !franchise && taxReason !== "exempt") ||
      (franchise && (!french || doc.customer.country !== "FR")) ||
      (taxReason === "reverse_charge" && !doc.customer.vatId) ||
      (taxBasis !== undefined && !isBasis(taxBasis)) ||
      (!standard && !franchise && !serviceRule && !untaxed && !isBasis(taxBasis)))
    throw new Error("Missing or invalid fiscal VAT treatment");
  const groups = new Map<number, { rate: number; net: number; vat: number }>();
  for (const line of doc.lines) {
    const { rate, vat, net, gross, discountNet = 0 } = line;
    if (!["goods", "services"].includes(line.kind) ||
        (line.unit !== undefined && (!isBasis(line.unit) || line.unit.length > 32)) ||
        (line.taxBasis !== undefined && !isBasis(line.taxBasis)) ||
        !Number.isSafeInteger(discountNet) || !Number.isSafeInteger(net + discountNet) ||
        (discountNet !== 0 && Math.sign(discountNet) !== (doc.original ? -1 : 1)))
      throw new Error("Invalid fiscal line details");
    if (consumer ? (consumer.scheme === "small_seller" ? rate !== 20 :
      !(rate > 0 && rate <= 100 && Math.round(rate * 100) / 100 === rate)) :
      standard ? (rate === 0 ? !line.taxBasis : !rates.includes(rate)) : rate !== 0)
      throw new Error("Unsupported VAT rate or missing line exemption");
    if ((rate === 0 && vat !== 0) || (vat && Math.sign(vat) !== Math.sign(gross)) ||
        Math.abs(vat - gross * rate / (100 + rate)) >= (doc.original ? 2 : 1))
      throw new Error("Inconsistent line VAT");
    const group = groups.get(rate) ?? { rate, net: 0, vat: 0 };
    group.net += net;
    group.vat += vat;
    if (!Number.isSafeInteger(group.net) || !Number.isSafeInteger(group.vat))
      throw new Error("Invalid fiscal VAT totals");
    groups.set(rate, group);
  }
  let basis = taxBasis;
  if (franchise) {
    const issued = doc.original?.issuedAt ?? doc.issuedAt;
    basis = issued < Date.parse("2027-01-01T00:00:00+01:00") / 1000
      ? "TVA non applicable, art. 293 B du CGI"
      : "TVA non applicable, art. L. 233-3 du CIBS";
  }
  return { groups: [...groups.values()].sort((a, b) => b.rate - a.rate), basis, serviceRule };
}
