import { verifySeries, type FiscalLedger } from "./config.js";
import { loadQuarterRate, toEuroMinor, validateEuroRate, type EuroRate } from "./exchange.js";
import type { FiscalDocument } from "./model.js";
import { invoiceTotals } from "./pricing.js";
import { testFlag } from "./database.js";

const columns = [
  "environment", "type", "number", "issue_date", "tax_point", "original_number", "original_date",
  "adjustment_reason", "seller_vat_id", "customer_name", "customer_country", "customer_address",
  "customer_registration", "customer_vat_id", "vat_treatment", "vat_rate_percent", "currency",
  "net", "vat", "gross", "status", "ecb_date", "units_per_eur", "net_eur", "vat_eur", "gross_eur",
  "provider", "invoice_ref", "source", "event_ref", "pdf_sha256",
];

interface Entry {
  number: number;
  snapshot: string;
  status: string | null;
  provider: string;
  invoice_ref: string;
  source: string;
  event_ref: string;
  sha256: string;
}

function monthStart(year: number, month: number, hour: Intl.DateTimeFormat) {
  const midnightUtc = Date.UTC(year, month, 1);
  return midnightUtc / 1000 - Number(hour.format(midnightUtc)) * 3600;
}

export function cell(value: string | null) {
  const text = (value ?? "").replace(/[\p{Cc}\u2028\u2029]/gu, " ");
  const escape = /^[\s\p{Cf}]*[=+@-]/u.test(text.normalize("NFKC"));
  return '"' + (escape ? "'" : "") + text.replaceAll('"', '""') + '"';
}

export function amount(cents: number) {
  if (!Number.isSafeInteger(cents)) throw new Error("Invalid journal amount");
  const digits = String(Math.abs(cents)).padStart(3, "0");
  return (cents < 0 ? "-" : "") + digits.slice(0, -2) + "," + digits.slice(-2);
}

export type JournalEntry = Omit<Entry, "snapshot" | "status"> & { doc: FiscalDocument; status: string };

function row(entry: JournalEntry, date: Intl.DateTimeFormat) {
  const { doc } = entry;
  const { customer, original, euro } = doc;
  const rates = new Set(doc.lines.map((line) => line.rate));
  return [...rates].map((rate) => {
    const totals = rates.size === 1 ? doc : invoiceTotals(doc.lines.filter((line) => line.rate === rate));
    const eur = euro ?? totals;
    return [
      doc.test ? "test" : "live", original ? "credit_note" : "invoice", doc.number,
      date.format(doc.issuedAt * 1000), date.format(doc.taxPoint * 1000), cell(original?.number ?? null),
      original ? date.format(original.issuedAt * 1000) : "", cell(original?.reason ?? null), cell(doc.seller.vatId),
      cell(customer.name), cell(customer.country), cell(customer.address), cell(customer.registration),
      cell(customer.vatId), cell(doc.taxReason), doc.taxReason === "untaxed" ? "" : String(rate).replace(".", ","), cell(doc.currency.toUpperCase()),
      amount(totals.net), amount(totals.vat), amount(totals.gross), entry.status,
      euro?.rate.date ?? "", euro?.rate.unitsPerEuro.replace(".", ",") ?? "",
      amount(eur.net), amount(eur.vat), amount(eur.net + eur.vat),
      cell(entry.provider), cell(entry.invoice_ref), cell(entry.source), cell(entry.event_ref), cell(entry.sha256),
    ].join(";") + "\r\n";
  }).join("");
}

export async function salesJournalCsv(config: FiscalLedger, month: string) {
  const match = /^([2-9]\d{3})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) return null;
  const timeZone = config.seller.country === "FR" ? "Europe/Paris" : "Europe/Sofia";
  const hour = new Intl.DateTimeFormat("en", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const start = monthStart(Number(match[1]), Number(match[2]) - 1, hour);
  const end = monthStart(Number(match[1]), Number(match[2]), hour);
  return (await salesJournal(config, start, end)).csv();
}

interface Summary {
  first: number;
  last: number;
  through: number;
  invoices: number;
  credits: number;
  voids: number;
  open: number;
  uncollectible: number;
  net: number;
  vat: number;
}

export async function salesJournal(config: FiscalLedger, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end)
    throw new Error("Invalid sales journal range");
  const test = Number(config.test);
  const lastNumber = await verifySeries(config);
  const summary = await config.db.prepare(
    `WITH entries AS (
      SELECT d.number,d.original_number,s.status,
        CASE WHEN d.currency='eur' THEN d.net ELSE CAST(json_extract(d.snapshot,'$.euro.net') AS SIGNED) END AS net,
        CASE WHEN d.currency='eur' THEN d.vat ELSE CAST(json_extract(d.snapshot,'$.euro.vat') AS SIGNED) END AS vat
      FROM fiscal_documents d JOIN fiscal_document_state s ON s.number=d.number
      WHERE d.issued_at>=? AND d.issued_at<? AND ${testFlag(config.db, "d.")}=? AND d.number BETWEEN ? AND ?
    )
    SELECT coalesce(min(number),0) AS first,coalesce(max(number),0) AS last,
      coalesce((SELECT max(number) FROM fiscal_documents),0) AS through,
      count(*)-count(original_number) AS invoices,count(original_number) AS credits,
      count(CASE WHEN status='void' THEN 1 END) AS voids,
      count(CASE WHEN original_number IS NULL AND status IS NULL THEN 1 END) AS open,
      count(CASE WHEN original_number IS NULL AND status='uncollectible' THEN 1 END) AS uncollectible,
      coalesce(sum(CASE WHEN status='void' THEN 0 ELSE net END),0) AS net,
      coalesce(sum(CASE WHEN status='void' THEN 0 ELSE vat END),0) AS vat
    FROM entries`,
  ).bind(start, end, test, config.firstNumber, lastNumber).first<Summary>();
  if (!summary || !Object.values(summary).every(Number.isSafeInteger) || !Number.isSafeInteger(summary.net + summary.vat))
    throw new Error("Invalid sales journal totals");
  const { first, last } = summary;
  const timeZone = config.seller.country === "FR" ? "Europe/Paris" : "Europe/Sofia";
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone });

  async function* pages() {
    if (!last) return;
    let cursor = first - 1;
    while (cursor < last) {
      const { results } = await config.db.prepare(
        `SELECT d.number,d.snapshot,d.provider,d.invoice_ref,d.source,d.event_ref,d.sha256,s.status
         FROM fiscal_documents d JOIN fiscal_document_state s ON s.number=d.number
         WHERE d.number>? AND d.number<=? AND d.issued_at>=? AND d.issued_at<?
           AND ${testFlag(config.db, "d.")}=? ORDER BY d.number LIMIT 100`,
      ).bind(cursor, last, start, end, test).all<Entry>();
      const next = results.at(-1);
      if (!next) throw new Error("Incomplete sales journal");
      cursor = next.number;
      yield results.map(({ snapshot, ...entry }) => {
        const doc = JSON.parse(snapshot) as FiscalDocument;
        if (doc.euro) validateEuroRate(doc.euro.rate, doc.currency, doc.taxPoint, !!doc.original);
        return { ...entry, doc, status: entry.status ?? (doc.original ? "issued" : "open") };
      });
    }
  }

  function csv() {
    return journalCsv(columns, pages(), (entry) => row(entry, date));
  }
  return { ...summary, start, end, pages, csv };
}

export function journalCsv<T>(headers: string[], pages: AsyncGenerator<T[]>, render: (entry: T) => string) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("\uFEFF" + headers.join(";") + "\r\n"));
    },
    async pull(controller) {
      const { value, done } = await pages.next();
      if (done) return controller.close();
      controller.enqueue(encoder.encode(value.map(render).join("")));
    },
    async cancel() {
      await pages.return(undefined);
    },
  });
}

const quarterColumns = [
  "environment", "quarter", "type", "original_quarter", "scheme", "customer_country",
  "vat_country", "vat_rate_percent", "currency", "net", "vat", "gross",
];

type Amounts = Pick<FiscalDocument, "net" | "vat" | "gross">;

interface QuarterGroup extends Amounts {
  currency: string;
  prior: number;
  original_point: number | null;
  scheme: NonNullable<FiscalDocument["euConsumerVat"]>["scheme"];
  customer_country: string;
  vat_country: string;
  rate: string;
}

function quarterEnd(period: string) {
  const [year, quarter] = period.split("-Q").map(Number);
  return new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
}

export async function euVatQuarterCsv(config: FiscalLedger, quarter: string, through?: number) {
  if (typeof quarter !== "string") return null;
  const match = /^([2-9]\d{3})-Q([1-4])$/.exec(quarter);
  if (!match) return null;
  const year = Number(match[1]);
  const month = (Number(match[2]) - 1) * 3;
  const timeZone = "Europe/Sofia";
  const hour = new Intl.DateTimeFormat("en", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const start = monthStart(year, month, hour);
  const end = monthStart(year, month + 3, hour);
  const last = Math.min(await verifySeries(config), through ?? Number.MAX_SAFE_INTEGER);
  const { db } = config;
  const mysql = db.dialect === "mysql";
  const saleField = (path: string) => {
    const field = `json_extract(sale.snapshot,'$.${path}')`;
    return mysql ? `json_unquote(${field})` : field;
  };
  const scheme = saleField("euConsumerVat.scheme");
  const lines = mysql
    ? `CAST(item.rate AS CHAR) AS rate,item.net,item.vat,item.gross
       FROM movements JOIN JSON_TABLE(json_extract(movements.snapshot,'$.lines'),'$[*]' COLUMNS(
         rate DECIMAL(5,2) PATH '$.rate',net BIGINT PATH '$.net',vat BIGINT PATH '$.vat',gross BIGINT PATH '$.gross'
       )) item ON TRUE`
    : `CAST(json_extract(item.value,'$.rate') AS CHAR) AS rate,
       json_extract(item.value,'$.net') AS net, json_extract(item.value,'$.vat') AS vat,
       json_extract(item.value,'$.gross') AS gross
       FROM movements JOIN json_each(snapshot,'$.lines') item`;

  // Each movement contributes its own signed lines exactly once. The original sale fixes
  // the tax jurisdiction even if the seller switched schemes before issuing a credit.
  const { results } = await config.db.prepare(
    `WITH movements AS (
     SELECT CASE WHEN d.original_number IS NOT NULL THEN sale.tax_point END AS original_point,
       ${scheme} AS scheme,
       ${saleField("customer.country")} AS customer_country,
       ${saleField("euConsumerVat.country")} AS vat_country,
       d.currency, d.snapshot, d.tax_point<? AS prior
     FROM fiscal_documents d
     JOIN fiscal_documents sale ON sale.number=coalesce(d.original_number,d.number)
     WHERE ((d.tax_point>=? AND d.tax_point<?) OR (d.original_number IS NOT NULL AND d.tax_point<?
         AND d.currency<>'eur' AND ${scheme}='oss'))
       AND d.number BETWEEN ? AND ?
       AND ${testFlag(db, "d.")}=? AND ${testFlag(db, "sale.")}=?
       AND ${scheme} IN ('small_seller','oss')
       AND NOT EXISTS (SELECT 1 FROM fiscal_document_state WHERE number=sale.number AND status='void')
    ), items AS (
     SELECT original_point,scheme,customer_country,vat_country,currency,prior,${lines}
     WHERE currency='eur' OR scheme='oss'
     UNION ALL
     SELECT original_point,scheme,customer_country,vat_country,'eur',prior,
       CAST(json_extract(snapshot,'$.lines[0].rate') AS CHAR),
       CAST(json_extract(snapshot,'$.euro.net') AS SIGNED), CAST(json_extract(snapshot,'$.euro.vat') AS SIGNED),
       CAST(json_extract(snapshot,'$.euro.net') AS SIGNED)+CAST(json_extract(snapshot,'$.euro.vat') AS SIGNED)
     FROM movements WHERE currency<>'eur' AND scheme='small_seller'
    )
     SELECT original_point,scheme,customer_country,vat_country,currency,rate,prior,
       sum(net) AS net,sum(vat) AS vat,sum(gross) AS gross
     FROM items GROUP BY original_point,scheme,customer_country,vat_country,currency,rate,prior`,
  ).bind(start, start, end, start, config.firstNumber, last, Number(config.test), Number(config.test)).all<QuarterGroup>();

  // SQLite has no IANA time zones. Merge corrections by the original Sofia quarter.
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit" });
  const movements = new Map<string, { currency: string; period: string; key: string; current: Amounts; prior: Amounts }>();
  for (const row of results) {
    const rate = Number(row.rate);
    if (!/^[A-Z]{2}$/.test(row.customer_country) || !/^[A-Z]{2}$/.test(row.vat_country) ||
        !(rate > 0 && rate <= 100 && Math.round(rate * 100) / 100 === rate))
      throw new Error("Invalid EU VAT group");
    let original = "";
    if (row.original_point !== null) {
      const [year, month] = calendar.format(row.original_point * 1000).split("-");
      original = year + "-Q" + Math.ceil(Number(month) / 3);
    }
    const key = [
      config.test ? "test" : "live", quarter, original ? "credit_note" : "invoice", original, row.scheme,
      row.customer_country, row.vat_country, String(rate).replace(".", ","), "EUR",
    ].join(";");
    const id = key + ";" + row.currency;
    const movement = movements.get(id) ?? {
      key, currency: row.currency, period: original || quarter,
      current: { net: 0, vat: 0, gross: 0 }, prior: { net: 0, vat: 0, gross: 0 },
    };
    const totals = row.prior ? movement.prior : movement.current;
    for (const field of ["net", "vat", "gross"] as const) {
      if (!Number.isSafeInteger(row[field]) || !Number.isSafeInteger(totals[field] + row[field]))
        throw new Error("Invalid EU VAT amount");
      totals[field] += row[field];
    }
    if (totals.net + totals.vat !== totals.gross) throw new Error("Invalid EU VAT totals");
    movements.set(id, movement);
  }
  const groups = new Map<string, Amounts>();
  const rates = new Map<string, EuroRate>();
  for (const { key, currency, period, current, prior } of movements.values()) {
    if (!current.net && !current.vat) continue;
    const id = period + currency;
    let rate = rates.get(id);
    if (currency !== "eur" && !rate) {
      const lastDay = quarterEnd(period);
      rate = await (config.loadQuarterRate ?? loadQuarterRate)(currency, lastDay, config.db);
      if (rate.currency !== currency || rate.date < lastDay) throw new Error("Invalid OSS currency rate");
      rates.set(id, rate);
    }
    const totals = groups.get(key) ?? { net: 0, vat: 0, gross: 0 };
    for (const field of ["net", "vat"] as const)
      totals[field] += toEuroMinor(prior[field] + current[field], rate) - toEuroMinor(prior[field], rate);
    totals.gross = totals.net + totals.vat;
    if (![totals.net, totals.vat, totals.gross].every(Number.isSafeInteger)) throw new Error("Invalid EU VAT totals");
    groups.set(key, totals);
  }
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("\uFEFF" + quarterColumns.join(";") + "\r\n"));
      for (const key of [...groups.keys()].sort()) {
        const { net, vat, gross } = groups.get(key)!;
        controller.enqueue(encoder.encode([key, amount(net), amount(vat), amount(gross)].join(";") + "\r\n"));
      }
      controller.close();
    },
  });
}
