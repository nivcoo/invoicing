import type { FiscalLine } from "./model.js";

type LineDetails = Pick<FiscalLine, "kind" | "description" | "quantity" | "unit" | "rate" | "taxBasis"> &
  Partial<Pick<FiscalLine, "start" | "end">>;

export type PriceLineInput = LineDetails & (
  | { unitNet: number; discountNet?: number; unitGross?: never; discountGross?: never }
  | { unitGross: number; discountGross?: number; unitNet?: never; discountNet?: never }
);

function cents(value: number | undefined) {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid price in cents");
  return BigInt(value);
}

function safeAmount(value: bigint) {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error("Fiscal amount exceeds the safe integer range");
  return result;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

export function taxInCents(amount: bigint, rate: number, inclusive: boolean) {
  const points = Math.round(rate * 100);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100 || points / 100 !== rate)
    throw new Error("Invalid VAT rate");
  const basisPoints = BigInt(points);
  const divisor = inclusive ? 10000n + basisPoints : 10000n;
  return (amount * basisPoints + divisor / 2n) / divisor;
}

export function priceLine(input: PriceLineInput): FiscalLine {
  const { kind, description, quantity, unit, rate, taxBasis, start = null, end = null } = input;
  if ((kind !== "goods" && kind !== "services") || !text(description, 4096) ||
      (unit !== undefined && !text(unit, 32)) || (taxBasis !== undefined && !text(taxBasis, 512)) ||
      !Number.isSafeInteger(quantity) || quantity <= 0 ||
      (start !== null && (!Number.isSafeInteger(start) || start < 1)) ||
      (end !== null && (!Number.isSafeInteger(end) || end <= (start ?? 1))))
    throw new Error("Invalid fiscal line details");
  const inclusive = input.unitGross !== undefined;
  if (inclusive === (input.unitNet !== undefined) ||
      (inclusive ? input.discountNet : input.discountGross) !== undefined)
    throw new Error("Use one price basis for both unit price and discount");
  const subtotal = cents(inclusive ? input.unitGross : input.unitNet) * BigInt(quantity);
  safeAmount(subtotal);
  const reduction = inclusive ? input.discountGross : input.discountNet;
  const discount = reduction === undefined ? 0n : cents(reduction);
  if (discount > subtotal) throw new Error("Discount exceeds the line amount");

  const amount = subtotal - discount;
  const vat = taxInCents(amount, rate, inclusive);
  const net = inclusive ? amount - vat : amount;
  const discountNet = inclusive && discount ? subtotal - taxInCents(subtotal, rate, true) - net : discount;
  return {
    kind, description, quantity, rate, start, end,
    ...(unit !== undefined ? { unit } : {}),
    ...(taxBasis !== undefined ? { taxBasis } : {}),
    ...(discount ? { discountNet: safeAmount(discountNet) } : {}),
    net: safeAmount(net), vat: safeAmount(vat), gross: safeAmount(net + vat),
  };
}

export function invoiceTotals(lines: readonly FiscalLine[]) {
  if (!Array.isArray(lines) || !lines.length) throw new Error("Missing fiscal lines");
  let net = 0n;
  let vat = 0n;
  for (const line of lines) {
    if (![line.net, line.vat, line.gross].every(Number.isSafeInteger) ||
        BigInt(line.net) + BigInt(line.vat) !== BigInt(line.gross))
      throw new Error("Invalid fiscal line amounts");
    net += BigInt(line.net);
    vat += BigInt(line.vat);
  }
  return { net: safeAmount(net), vat: safeAmount(vat), gross: safeAmount(net + vat) };
}
