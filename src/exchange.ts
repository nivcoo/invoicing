import type { InvoiceDatabase } from "./database.js";

export interface EuroRate {
  /** Publication on the tax point's local date, which can be later than the sale. */
  dayPublishedAt?: number;
  date: string;
  currency: "usd" | "gbp";
  unitsPerEuro: string;
}

const sofia = new Intl.DateTimeFormat("en", {
  timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const frankfurt = new Intl.DateTimeFormat("en", {
  timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
// The ECB determines new rates around 14:10 Frankfurt time. From 14:00, require
// the day's actual release, even if issuance has to wait for the next retry.
const requireReleaseFrom = 15; // Europe/Sofia
const day = 86_400_000;
const cachedRates = new Map<EuroRate["currency"], EuroRate>();

function easterSunday(year: number) {
  const century = Math.floor(year / 100);
  const leapCenturies = Math.floor(century / 4);
  const golden = year % 19;
  const correction = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const epact = (19 * golden + century - leapCenturies - correction + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(year % 100 / 4) - epact - year % 4) % 7;
  const shift = Math.floor((golden + 11 * epact + 22 * weekday) / 451);
  const offset = epact + weekday - 7 * shift + 114;
  return Date.UTC(year, Math.floor(offset / 31) - 1, offset % 31 + 1);
}

function targetDay(time: number, direction: -1 | 1) {
  for (;;) {
    const date = new Date(time);
    const easter = easterSunday(date.getUTCFullYear());
    const iso = date.toISOString().slice(0, 10);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !["01-01", "05-01", "12-25", "12-26"].includes(iso.slice(5)) &&
        time !== easter - 2 * day && time !== easter + day) return iso;
    time += direction * day;
  }
}

function businessDay(taxPoint: number) {
  if (!Number.isSafeInteger(taxPoint) || taxPoint <= 0) throw new Error("Invalid ECB tax point");
  const parts = Object.fromEntries(sofia.formatToParts(taxPoint * 1000).map(p => [p.type, Number(p.value)]));
  const time = Date.UTC(parts.year, parts.month - 1, parts.day);
  const date = new Date(time).toISOString().slice(0, 10);
  return { date, hour: parts.hour, open: targetDay(time, -1) === date, previous: targetDay(time - day, -1) };
}

interface Publication {
  published_at: number;
  usd: string;
  gbp: string;
}

async function savedPublication(db: InvoiceDatabase | undefined, date: string) {
  return db?.prepare("SELECT published_at,usd,gbp FROM fiscal_ecb_publications WHERE day=?")
    .bind(date).first<Publication>();
}

async function readEcb(url: string) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000), redirect: "manual", cache: "no-store",
  });
  if (!response.ok) throw new Error("ECB publication unavailable");
  return response.text();
}

// MID publishes the time and both quotes in one release. Keep them together for late Stripe events.
async function publication(db: InvoiceDatabase | undefined, date: string): Promise<Publication> {
  const saved = await savedPublication(db, date);
  if (saved) return saved;
  const feed = await readEcb("https://mid.ecb.europa.eu/rss/mid.xml");
  let release: { id: string; published: number } | undefined;
  for (const [item] of feed.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    if (!item.includes("<title>Euro foreign exchange reference rates</title>")) continue;
    const time = /<pubDate>([^<]+ [+-]\d{4})<\/pubDate>/.exec(item)?.[1];
    const published = Date.parse(time ?? "");
    if (!Number.isFinite(published) || published > Date.now()) throw new Error("Invalid ECB publication date");
    if (new Date(published).toISOString().slice(0, 10) !== date) continue;
    const id = /<link>https:\/\/mid\.ecb\.europa\.eu\/rel\/([a-f0-9]{32})\.xml<\/link>/.exec(item)?.[1];
    if (!id || release) throw new Error("Invalid or ambiguous ECB publication");
    release = { id, published };
  }
  if (!release) throw new Error("Missing ECB publication for " + date);

  const xml = await readEcb("https://mid.ecb.europa.eu/rel/" + release.id + ".xml");
  const stamp = frankfurt.formatToParts(release.published);
  const localTime = Object.fromEntries(stamp.map(p => [p.type, p.value]));
  const time = date + "T" + localTime.hour + ":" + localTime.minute + ":" + localTime.second;
  const daily = /<fx:dailyrates id="([^"]+)">([\s\S]*?)<\/fx:dailyrates>/.exec(xml);
  if (!xml.includes("<escb:releaseType>EuroForeignExchangeReferenceRates</escb:releaseType>") ||
      !xml.includes("<escb:publicationDateTime>" + time + "</escb:publicationDateTime>") ||
      !/<fx:eurofxref [^>]*refcur="EUR" refamt="1"/.test(xml) ||
      !daily || Date.parse(daily[1] + " UTC") !== Date.parse(date))
    throw new Error("Mismatched ECB publication for " + date);

  const quotes = daily[2];
  function quote(currency: EuroRate["currency"]) {
    const pattern = new RegExp('<fx:currency code="' + currency.toUpperCase() + '" [^>]*?rate="([^"]+)"', "g");
    const values = [...quotes.matchAll(pattern)];
    if (values.length !== 1) throw new Error("Missing or ambiguous ECB quote");
    const unitsPerEuro = values[0][1];
    checkRate({ currency, date, unitsPerEuro });
    return unitsPerEuro;
  }
  const row = { published_at: release.published / 1000, usd: quote("usd"), gbp: quote("gbp") };
  if (db) {
    const conflict = db.dialect === "mysql" ? "ON DUPLICATE KEY UPDATE day=day" : "ON CONFLICT(day) DO NOTHING";
    const result = await db.prepare(`INSERT INTO fiscal_ecb_publications(day,published_at,usd,gbp)
      VALUES (?,?,?,?) ${conflict}`).bind(date, row.published_at, row.usd, row.gbp).run();
    if (db.dialect === "mysql" || !result.meta.changes) {
      const prior = await savedPublication(db, date);
      if (prior?.published_at !== row.published_at || prior.usd !== row.usd || prior.gbp !== row.gbp)
        throw new Error("Conflicting ECB publications");
    }
  }
  return row;
}

export async function collectEuroPublication(db: InvoiceDatabase, now: number) {
  const today = businessDay(now);
  if (today.open && today.hour >= 17) await publication(db, today.date);
}

function referenceDay(taxPoint: number, published?: number) {
  const { date, hour, previous, open } = businessDay(taxPoint);
  if (published === undefined) {
    if (open && hour >= requireReleaseFrom) throw new Error("Missing ECB publication time");
    return previous;
  }
  if (!open || !Number.isSafeInteger(published) || businessDay(published).date !== date)
    throw new Error("Invalid ECB publication time");
  return taxPoint >= published ? date : previous;
}

function checkRate({ date, currency, unitsPerEuro }: EuroRate) {
  if ((currency !== "usd" && currency !== "gbp") ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || typeof unitsPerEuro !== "string" ||
      !/^(?:0|[1-9]\d{0,3})(?:\.\d{1,8})?$/.test(unitsPerEuro) || Number(unitsPerEuro) <= 0)
    throw new Error("Invalid ECB exchange rate");
}

export function validateEuroRate(rate: EuroRate, currency: string, taxPoint: number, credit = false) {
  checkRate(rate);
  const date = businessDay(taxPoint).date;
  const valid = (credit && rate.date < date) || rate.date === referenceDay(taxPoint, rate.dayPublishedAt);
  if (rate.currency !== currency || !valid)
    throw new Error("Mismatched ECB exchange rate");
}

async function fetchEuroRate(currency: string, date: string, db?: InvoiceDatabase): Promise<EuroRate> {
  if (currency !== "usd" && currency !== "gbp") throw new Error("Unsupported ECB currency");
  const cached = cachedRates.get(currency);
  if (cached?.date === date) return cached;
  const saved = await savedPublication(db, date);
  if (saved) {
    const rate = { currency, date, unitsPerEuro: saved[currency] } as const;
    checkRate(rate);
    return rate;
  }
  // Earlier observations (e.g. the first invoice after installation) are available in SDMX.
  const url = "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/";
  const xml = await readEcb(url + currency + ".xml");
  const series = '<Series FREQ="D" CURRENCY="' + currency.toUpperCase() + '" CURRENCY_DENOM="EUR" EXR_TYPE="SP00" EXR_SUFFIX="A"';
  const start = xml.indexOf(series);
  const end = xml.indexOf("</Series>", start);
  const observation = '<Obs TIME_PERIOD="' + date + '"';
  const index = xml.indexOf(observation, start);
  if (start < 0 || index < 0 || index >= end || xml.indexOf(observation, index + 1) !== -1)
    throw new Error("Missing or ambiguous ECB exchange rate for " + date);
  const value = /^\s+OBS_VALUE="([^"]+)"\s+OBS_STATUS="A"/.exec(xml.slice(index + observation.length, end));
  if (!value) throw new Error("Invalid ECB observation");
  const rate: EuroRate = Object.freeze({ currency, date, unitsPerEuro: value[1] });
  checkRate(rate);
  cachedRates.set(currency, rate);
  return rate;
}

export async function loadEuroRate(currency: string, taxPoint: number, db?: InvoiceDatabase): Promise<EuroRate> {
  if (currency !== "usd" && currency !== "gbp") throw new Error("Unsupported ECB currency");
  const today = businessDay(taxPoint);
  if (!today.open || today.hour < requireReleaseFrom) return fetchEuroRate(currency, today.previous, db);
  const release = await publication(db, today.date);
  const dayPublishedAt = release.published_at;
  const date = referenceDay(taxPoint, dayPublishedAt);
  const unitsPerEuro = date === today.date ? release[currency] : (await fetchEuroRate(currency, date, db)).unitsPerEuro;
  const rate: EuroRate = { currency, date, unitsPerEuro, dayPublishedAt };
  checkRate(rate);
  return rate;
}

export async function loadQuarterRate(currency: string, lastDay: string, db?: InvoiceDatabase) {
  if (!/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(lastDay)) throw new Error("Invalid VAT quarter end");
  return fetchEuroRate(currency, targetDay(Date.parse(lastDay), 1), db);
}

export function toEuroMinor(amount: number, rate?: EuroRate) {
  if (!Number.isSafeInteger(amount)) throw new Error("Invalid fiscal amount");
  if (rate === undefined) return amount;
  checkRate(rate);
  const [whole, fraction = ""] = rate.unitsPerEuro.split(".");
  const divisor = BigInt(whole + fraction);
  const numerator = BigInt(Math.abs(amount)) * 10n ** BigInt(fraction.length);
  const rounded = (numerator + divisor / 2n) / divisor;
  const result = Number(amount < 0 ? -rounded : rounded);
  if (!Number.isSafeInteger(result)) throw new Error("Euro amount exceeds the safe integer range");
  return result;
}
