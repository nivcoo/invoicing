import { documentLabels } from "./labels.js";
import { invoiceTotals } from "./pricing.js";
import type { CreditAllocation, FiscalAmounts, FiscalDocument, FiscalLine } from "./model.js";

export interface CreditedLine {
  line: number | null;
  gross: number;
  vat: number;
  discountNet: number;
  returnedQuantity: number;
}

interface CreditOptions {
  allocations?: CreditAllocation[];
  previous?: CreditedLine[];
  creditedVat?: number;
}

function share(value: number, part: number, total: number) {
  return Number((BigInt(value) * BigInt(part) + BigInt(total) / 2n) / BigInt(total));
}

function vatShare(amount: number, gross: number, vat: number, rate: number) {
  // Keep the balance within one cent of its rate even after many small refunds.
  const basisPoints = BigInt(Math.round(rate * 100));
  const divisor = 10000n + basisPoints;
  const target = BigInt(gross - amount) * basisPoints;
  const low = Number(target / divisor);
  const high = Number((target + divisor - 1n) / divisor);
  const balance = Math.max(low, Math.min(high, vat - share(amount, vat, gross)));
  return Math.max(0, Math.min(amount, vat - balance));
}

function outstanding(doc: FiscalDocument, previous: CreditedLine[], refunded: number, vat: number) {
  const lines = doc.lines.map((line, originalLine) => ({ ...line, originalLine }));
  const seen = new Set<number | null>();
  let unassigned: CreditedLine | undefined;
  for (const entry of previous) {
    const { line, gross, vat: tax, discountNet, returnedQuantity } = entry;
    if (seen.has(line) || ![gross, tax, discountNet, returnedQuantity].every(Number.isSafeInteger) ||
        gross <= 0 || tax < 0 || tax > gross || discountNet < 0 || returnedQuantity < 0)
      throw new Error("Invalid fiscal credit history");
    seen.add(line);
    refunded -= gross;
    vat -= tax;
    if (line === null) {
      if (discountNet || returnedQuantity) throw new Error("Invalid fiscal credit history");
      unassigned = entry;
      continue;
    }
    const item = lines[line];
    if (!Number.isSafeInteger(line) || !item || gross > item.gross || tax > item.vat || gross - tax > item.net ||
        discountNet > (item.discountNet ?? 0) || (gross === item.gross && discountNet !== (item.discountNet ?? 0)) ||
        returnedQuantity > item.quantity ||
        (gross === item.gross) !== (returnedQuantity === item.quantity))
      throw new Error("Invalid fiscal credit history");
    item.gross -= gross;
    item.vat -= tax;
    item.net -= gross - tax;
    item.quantity -= returnedQuantity;
    if (item.discountNet) item.discountNet -= discountNet;
  }
  if (refunded !== 0 || vat !== 0) throw new Error("Invalid fiscal credit history");
  return { lines, unassigned };
}

function reverse(item: FiscalLine, allocation?: CreditAllocation): FiscalLine {
  const amount = allocation ? allocation.amount : item.gross;
  const full = amount === item.gross;
  const quantity = allocation?.quantity === undefined ? item.quantity : allocation.quantity;
  if (allocation && (!Number.isSafeInteger(amount) || amount <= 0 || amount > item.gross ||
      !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > item.quantity ||
      (allocation.quantity !== undefined && ((quantity === item.quantity) !== full ||
        amount !== share(quantity, item.gross, item.quantity)))))
    throw new Error("Invalid fiscal credit allocation");
  const vat = full ? item.vat : vatShare(amount, item.gross, item.vat, item.rate);
  const line = { ...item, quantity, net: vat - amount, vat: 0 - vat, gross: 0 - amount };
  if (item.discountNet) line.discountNet = 0 - (full ? item.discountNet : share(amount, item.discountNet, item.gross));
  if (amount > 0 && (full || allocation?.quantity !== undefined)) line.returnedQuantity = quantity;
  return line;
}

function generalAdjustment(doc: FiscalDocument, gross: number, vat: number): FiscalLine {
  const { kind, rate, taxBasis } = doc.lines[0];
  if (doc.lines.some((line) => line.rate !== rate || line.kind !== kind || line.taxBasis !== taxBasis))
    throw new Error("Fiscal credit allocations required");
  const labels = documentLabels(doc.format?.language ?? (doc.seller.country === "FR" ? "fr" : "bg-en"));
  return {
    description: labels.both("credit") + " · " + labels.both("invoice") + " " + doc.number, kind, rate, quantity: 1,
    start: null, end: null, gross, vat, net: gross - vat, ...(taxBasis ? { taxBasis } : {}),
  };
}

export function creditAmounts(
  doc: FiscalDocument, refundedBefore: number, amount: number, taxPoint: number,
  { creditedVat, allocations, previous }: CreditOptions = {},
): FiscalAmounts {
  const { customer, currency, taxReason, taxBasis, mentions } = doc;
  const remaining = doc.gross - refundedBefore;
  if (doc.original || !doc.lines.length || ![doc.gross, doc.net, doc.vat, amount, refundedBefore, taxPoint].every(Number.isSafeInteger) ||
      doc.net < 0 || doc.vat < 0 || doc.net + doc.vat !== doc.gross || taxPoint < doc.taxPoint ||
      amount <= 0 || refundedBefore < 0 || amount > remaining)
    throw new Error("Invalid fiscal credit");
  const priorVat = creditedVat ?? (previous ? previous.reduce((total, row) => total + row.vat, 0)
    : share(refundedBefore, doc.vat, doc.gross));
  const remainingVat = doc.vat - priorVat;
  if (!Number.isSafeInteger(priorVat) || priorVat < 0 || priorVat > refundedBefore ||
      remainingVat < 0 || remainingVat > remaining)
    throw new Error("Invalid fiscal credit history");
  if (!previous && refundedBefore) {
    if (doc.lines.length !== 1 || doc.lines[0].discountNet || doc.lines[0].quantity !== 1)
      throw new Error("Missing fiscal credit history");
    previous = [{ line: 0, gross: refundedBefore, vat: priorVat, discountNet: 0, returnedQuantity: 0 }];
  }
  const { lines: balances, unassigned } = outstanding(doc, previous ?? [], refundedBefore, priorVat);
  const lines: FiscalLine[] = [];
  if (allocations !== undefined) {
    if (!Array.isArray(allocations) || !allocations.length || unassigned)
      throw new Error("Invalid fiscal credit allocations");
    const seen = new Set<number>();
    for (const allocation of allocations) {
      const index = allocation?.line;
      if (!Number.isSafeInteger(index) || !balances[index] || seen.has(index))
        throw new Error("Invalid fiscal credit allocation");
      seen.add(index);
      lines.push(reverse(balances[index], allocation));
    }
    if (amount === remaining && balances.some((line) => line.gross && !seen.has(line.originalLine)))
      throw new Error("Incomplete fiscal credit allocations");
  } else if (amount === remaining) {
    for (const item of balances) if (item.quantity) lines.push(reverse(item));
    if (unassigned) lines.push(generalAdjustment(doc, unassigned.gross, unassigned.vat));
  } else if (balances.length === 1 && !unassigned) {
    lines.push(reverse(balances[0], { line: 0, amount }));
  } else {
    lines.push(generalAdjustment(doc, -amount, 0 - vatShare(amount, remaining, remainingVat, doc.lines[0].rate)));
  }
  const { net, vat, gross } = invoiceTotals(lines);
  if (gross !== -amount || vat > 0 || net > 0 || -vat > remainingVat || -net > remaining - remainingVat ||
      (amount === remaining && vat !== -remainingVat))
    throw new Error("Invalid fiscal credit totals");
  return {
    customer, currency, taxReason, taxPoint, net, vat, gross, lines,
    ...(doc.euConsumerVat ? { euConsumerVat: doc.euConsumerVat } : {}),
    ...(taxBasis ? { taxBasis } : {}), ...(mentions ? { mentions } : {}),
  };
}
