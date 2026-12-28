import assert from "node:assert/strict";
import test from "node:test";
import { invoiceTotals, priceLine, type PriceLineInput } from "../src/pricing.js";

const item = { kind: "goods", description: "Notebook", quantity: 1, rate: 20 } as const;

test("net and gross prices produce the same lines and mixed-rate totals", () => {
  const prices = [
    { rate: 20, net: 100, vat: 20, gross: 120 },
    { rate: 9, net: 100, vat: 9, gross: 109 },
    { rate: 5.5, net: 200, vat: 11, gross: 211 },
    { rate: 2.1, net: 1000, vat: 21, gross: 1021 },
    { rate: 0, net: 56, vat: 0, gross: 56 },
  ];
  const lines = prices.map(({ rate, net, vat, gross }) => {
    const line = priceLine({ ...item, rate, unitNet: net });
    assert.deepEqual(line, { ...item, rate, net, vat, gross, start: null, end: null });
    assert.deepEqual(priceLine({ ...item, rate, unitGross: gross }), line);
    return line;
  });
  assert.deepEqual(invoiceTotals(lines), { net: 1456, vat: 61, gross: 1517 });
});

test("one line discount is applied before rounding VAT and preserves the original net price", () => {
  const service = {
    kind: "services", description: "Consulting", unit: "hour", quantity: 3, rate: 20,
    start: 1800000000, end: 1800010800, taxBasis: "Example basis",
  } as const;
  const line = priceLine({ ...service, unitGross: 1200, discountGross: 600 });
  assert.deepEqual(line, { ...service, discountNet: 500, net: 2500, vat: 500, gross: 3000 });
  assert.deepEqual(priceLine({ ...service, unitNet: 1000, discountNet: 500 }), line);
  const tiny = priceLine({ ...item, unitGross: 3, discountGross: 1 });
  assert.equal(tiny.net + tiny.discountNet!, 2);
  assert.deepEqual(invoiceTotals([tiny]), { net: 2, vat: 0, gross: 2 });
  const free = priceLine({ ...item, unitNet: 500, discountNet: 500 });
  assert.deepEqual(invoiceTotals([free]), { net: 0, vat: 0, gross: 0 });
});

test("VAT rounds half up once per line, including decimal rates and tax-inclusive ties", () => {
  assert.equal(priceLine({ ...item, quantity: 3, unitNet: 1 }).vat, 1);
  assert.equal(invoiceTotals(Array.from({ length: 3 }, () => priceLine({ ...item, unitNet: 1 }))).vat, 0);
  assert.equal(priceLine({ ...item, unitGross: 3 }).vat, 1);
  assert.equal(priceLine({ ...item, rate: 9, unitNet: 50 }).vat, 5);
  assert.equal(priceLine({ ...item, rate: 5.5, unitNet: 100 }).vat, 6);
  assert.equal(priceLine({ ...item, rate: 2.1, unitNet: 500 }).vat, 11);
  assert.equal(priceLine({ ...item, rate: 8.03, unitNet: 10000 }).vat, 803);
});

test("ambiguous prices, invalid amounts, rates and periods are rejected at runtime", () => {
  const priced = { ...item, unitGross: 100 };
  for (const invalid of [
    item, { ...priced, unitNet: 100 }, { ...priced, discountNet: 0 }, { ...item, unitNet: 100, discountGross: 20 },
    { ...priced, unitGross: -1 }, { ...priced, unitGross: 1.1 }, { ...priced, discountGross: -1 },
    { ...priced, discountGross: 101 }, { ...priced, quantity: 0 }, { ...priced, quantity: 1.5 },
    { ...priced, start: 2, end: 2 }, { ...priced, description: " " }, { ...priced, unit: "a".repeat(33) },
    ...[-1, 100.01, 2.001, NaN, Infinity].map((rate) => ({ ...priced, rate })),
  ]) assert.throws(() => priceLine(invalid as PriceLineInput));
  assert.throws(() => invoiceTotals([]), /lines/);
  assert.throws(() => invoiceTotals([{ ...priceLine(priced), gross: 99 }]), /amounts/);
});

test("large prices use exact intermediate products and reject unsafe cents and totals", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const largest = priceLine({ ...item, unitGross: max });
  assert.deepEqual(invoiceTotals([largest]), { net: 7505999378950826, vat: 1501199875790165, gross: max });
  assert.deepEqual(priceLine({ ...item, unitNet: largest.net }), largest);
  assert.throws(() => priceLine({ ...item, unitNet: max + 1 }), /cents/);
  assert.throws(() => priceLine({ ...item, unitGross: max, quantity: 2 }), /safe integer/);
  assert.throws(() => priceLine({ ...item, unitNet: max }), /safe integer/);
  assert.throws(() => invoiceTotals([largest, priceLine({ ...item, unitGross: 1 })]), /safe integer/);
});
