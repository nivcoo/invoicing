import type { InvoiceDatabase } from "./database.js";

export interface EuroRate {
  /** Publication on the tax point's local date, which can be later than the sale. */
  dayPublishedAt?: number;
  daily?: true;
  date: string;
  currency: "usd" | "gbp";
  unitsPerEuro: string;
}

const sofia = new Intl.DateTimeFormat("en", {
  timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const frankfurt = new Intl.DateTimeFormat("en", {
  timeZone: "Europe/Berlin", timeZoneName: "longOffset", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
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

class EcbUnavailable extends Error {}

async function readEcb(url: string, deadline?: AbortSignal, body?: string) {
  try {
    const response = await fetch(url, {
      signal: deadline ? AbortSignal.any([deadline, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
      redirect: "manual", cache: "no-store",
      ...(body ? {
        method: "POST", body,
        headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"WS_searchReleases_Binder_searchReleases"' },
      } : {}),
    });
    if (!response.ok) throw new EcbUnavailable("ECB publication unavailable");
    return await response.text();
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError"))
      throw new EcbUnavailable("ECB publication unavailable", { cause: error });
    throw error;
  }
}

interface Release {
  id: string;
  published: number;
}

async function releaseIndex(days: Set<string>, deadline?: AbortSignal) {
  const feed = await readEcb("https://mid.ecb.europa.eu/rss/mid.xml", deadline);
  const releases = new Map<string, Release>();
  for (const [item] of feed.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    if (!item.includes("<title>Euro foreign exchange reference rates</title>")) continue;
    const time = /<pubDate>([^<]+ [+-]\d{4})<\/pubDate>/.exec(item)?.[1];
    const published = Date.parse(time ?? "");
    if (!Number.isFinite(published) || published > Date.now()) throw new Error("Invalid ECB publication date");
    const date = new Date(published).toISOString().slice(0, 10);
    if (!days.has(date)) continue;
    const id = /<link>https:\/\/mid\.ecb\.europa\.eu\/rel\/([a-f0-9]{32})\.xml<\/link>/.exec(item)?.[1];
    if (!id || releases.has(date)) throw new Error("Invalid or ambiguous ECB publication");
    releases.set(date, { id, published });
  }
  return releases;
}

function publicationTime(date: string, time?: string) {
  const invalid = new Error("Invalid ECB release for " + date);
  const offset = frankfurt.formatToParts(Date.parse(date)).find(p => p.type === "timeZoneName")!.value.slice(3);
  const published = Date.parse(time + offset);
  if (!Number.isFinite(published) || published > Date.now()) throw invalid;
  const parts = Object.fromEntries(frankfurt.formatToParts(published).map(p => [p.type, p.value]));
  if (time !== date + "T" + parts.hour + ":" + parts.minute + ":" + parts.second ||
      new Date(published).toISOString().slice(0, 10) !== date) throw invalid;
  return published;
}

async function searchReleases(days: Set<string>, start: string, end: string, deadline: AbortSignal) {
  const body = '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sear="searchReleases">' +
    "<soapenv:Header/><soapenv:Body><sear:searchReleases>" +
    "<releaseType>EuroForeignExchangeReferenceRates</releaseType>" +
    "<startPublicationDate>" + start.split("-").reverse().join("/") + "</startPublicationDate>" +
    "<endPublicationDate>" + end.split("-").reverse().join("/") + "</endPublicationDate>" +
    "</sear:searchReleases></soapenv:Body></soapenv:Envelope>";
  const response = await readEcb("https://mid.ecb.europa.eu/searchReleases", deadline, body);
  const releases = new Map<string, Release>();
  for (const [result] of response.matchAll(/<results>[\s\S]*?<\/results>/g)) {
    if (!result.includes("<releaseType>EuroForeignExchangeReferenceRates</releaseType>")) continue;
    const time = /<publicationDate>(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2})<\/publicationDate>/.exec(result);
    if (!time) throw new Error("Invalid ECB publication date");
    const date = time[3] + "-" + time[2] + "-" + time[1];
    if (!days.has(date)) continue;
    const id = /<linkToPublication>https:\/\/mid\.ecb\.europa\.eu\/rel\/([a-f0-9]{32})\.xml<\/linkToPublication>/.exec(result)?.[1];
    if (!id || releases.has(date)) throw new Error("Invalid or ambiguous ECB publication");
    releases.set(date, { id, published: publicationTime(date, date + "T" + time[4]) });
  }
  return releases;
}

const releaseDay = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

function parsePublication(date: string, xml: string, release?: Release): Publication {
  const invalid = new Error("Invalid ECB release for " + date);
  if (!xml || xml.length > 1_048_576 || xml.includes("<!") || xml.includes("\0")) throw invalid;
  const header = /<escb:header>([\s\S]*?)<\/escb:header>/.exec(xml)?.[1];
  const body = /<escb:body>\s*<escb:content>\s*<fx:eurofxref ([^<>]*)>([\s\S]*?)<\/fx:eurofxref>\s*<\/escb:content>\s*<\/escb:body>/.exec(xml);
  const daily = body && /^\s*<fx:dailyrates id="([^"]+)">([\s\S]*?)<\/fx:dailyrates>\s*$/.exec(body[2]);
  if (!/^\s*(?:<\?xml [^<>]*\?>\s*)?<escb:externalMessage [^<>]*>/.test(xml) ||
      !xml.trimEnd().endsWith("</escb:externalMessage>") ||
      !xml.includes('xmlns:escb="http://escb.ecb.int/MarketInformationDissemination"') ||
      !xml.includes('xmlns:fx="http://escb.ecb.int/eurofxref"') ||
      !header?.includes("<escb:releaseType>EuroForeignExchangeReferenceRates</escb:releaseType>") ||
      !body || !/\brefcur="EUR"/.test(body[1]) || !/\brefamt="1"/.test(body[1]) ||
      !daily || daily[1].replace(/^0/, "") !== releaseDay.format(Date.parse(date))) throw invalid;
  for (const tag of ["escb:header", "escb:releaseType", "escb:publicationDateTime", "escb:releaseDateTime", "escb:body", "fx:eurofxref", "fx:dailyrates"]) {
    if (xml.indexOf("<" + tag) !== xml.lastIndexOf("<" + tag)) throw invalid;
  }
  const time = /<escb:publicationDateTime>([^<]+)<\/escb:publicationDateTime>/.exec(header)?.[1];
  const reference = publicationTime(date, time);
  const released = /<escb:releaseDateTime>([^<]+)<\/escb:releaseDateTime>/.exec(header)?.[1];
  const published = header.includes("<escb:releaseDateTime") ? publicationTime(date, released) : reference;
  if (release && reference !== release.published && published !== release.published) throw invalid;

  function quote(currency: EuroRate["currency"]) {
    const pattern = new RegExp('<fx:currency code="' + currency.toUpperCase() + '" [^<>]*?rate="([^"]+)"', "g");
    const values = [...daily![2].matchAll(pattern)];
    if (values.length !== 1) throw invalid;
    const unitsPerEuro = values[0][1];
    checkRate({ currency, date, unitsPerEuro });
    return unitsPerEuro;
  }
  return { published_at: published / 1000, usd: quote("usd"), gbp: quote("gbp") };
}

async function savePublication(db: InvoiceDatabase, date: string, row: Publication) {
  const conflict = db.dialect === "mysql" ? "ON DUPLICATE KEY UPDATE day=day" : "ON CONFLICT(day) DO NOTHING";
  const result = await db.prepare(`INSERT INTO fiscal_ecb_publications(day,published_at,usd,gbp)
    VALUES (?,?,?,?) ${conflict}`).bind(date, row.published_at, row.usd, row.gbp).run();
  if (db.dialect === "mysql" || !result.meta.changes) {
    const prior = await savedPublication(db, date);
    if (prior?.published_at !== row.published_at || prior.usd !== row.usd || prior.gbp !== row.gbp)
      throw new Error("Conflicting ECB publications");
  }
}

// MID publishes the time and both quotes in one release. Keep them together for late Stripe events.
async function publication(db: InvoiceDatabase | undefined, date: string): Promise<Publication> {
  const saved = await savedPublication(db, date);
  if (saved) return saved;
  const release = (await releaseIndex(new Set([date]))).get(date);
  if (!release) throw new Error("Missing ECB publication for " + date);
  const xml = await readEcb("https://mid.ecb.europa.eu/rel/" + release.id + ".xml");
  const row = parsePublication(date, xml, release);
  if (db) await savePublication(db, date, row);
  return row;
}

async function available<T>(result: Promise<T>) {
  try {
    return await result;
  } catch (error) {
    if (!(error instanceof EcbUnavailable)) throw error;
    return null;
  }
}

export async function historicalRates(db: InvoiceDatabase, taxPoints: readonly number[], options: {
  dryRun: boolean;
  readRelease?: (day: string) => Promise<string | null>;
  dailyRateFallback?: boolean;
}) {
  if (!Array.isArray(taxPoints) || typeof options.dryRun !== "boolean" ||
      (options.dailyRateFallback !== undefined && typeof options.dailyRateFallback !== "boolean"))
    throw new Error("Invalid ECB rate request");
  const quotes = new Set<string>();
  const times = new Map<string, number>();
  const pending = new Set<string>();
  for (const taxPoint of taxPoints) {
    const { date, open, hour, previous } = businessDay(taxPoint);
    if (open && hour >= requireReleaseFrom) pending.add(date);
    else quotes.add(previous);
    times.set(date, Math.min(taxPoint, times.get(date) ?? taxPoint));
  }
  function resolved(date: string, published: number) {
    const earliest = times.get(date)!;
    if (earliest < published) quotes.add(businessDay(earliest).previous);
    pending.delete(date);
  }
  const days = [...pending];
  for (let i = 0; i < days.length; i += 100) {
    const batch = days.slice(i, i + 100);
    const { results } = await db.prepare(
      "SELECT day,published_at FROM fiscal_ecb_publications WHERE day IN (" + batch.map(() => "?").join(",") + ")",
    ).bind(...batch).all<{ day: string; published_at: number }>();
    for (const row of results) resolved(row.day, row.published_at);
  }

  async function accept(date: string, xml: string, release?: Release) {
    const row = parsePublication(date, xml, release);
    if (!options.dryRun) await savePublication(db, date, row);
    resolved(date, row.published_at);
  }

  if (options.readRelease) {
    for (const date of pending) {
      const xml = await options.readRelease(date);
      if (xml !== null) await accept(date, xml);
    }
  }
  const end = businessDay(Math.floor(Date.now() / 1000)).date;
  const start = new Date(Date.parse(end) - 45 * day).toISOString().slice(0, 10);
  const recent = new Set([...pending].filter(date => date >= start && date <= end));
  if (recent.size) {
    const deadline = AbortSignal.timeout(35_000);
    const feed = await available(releaseIndex(recent, deadline));
    const releases = [...(feed ?? [])];
    for (const [date] of releases) recent.delete(date);
    if (recent.size) {
      const search = await available(searchReleases(recent, start, end, deadline));
      if (search) releases.push(...search);
    }
    for (let i = 0; i < releases.length && !deadline.aborted; i += 4) {
      const batch = releases.slice(i, i + 4);
      const files = await Promise.all(batch.map(([, release]) =>
        available(readEcb("https://mid.ecb.europa.eu/rel/" + release.id + ".xml", deadline))));
      for (const [index, [date, release]] of batch.entries()) {
        const xml = files[index];
        if (xml !== null) await accept(date, xml, release);
      }
    }
  }
  if (!options.dailyRateFallback) return { missing: [...pending].sort() };
  const daily = [...pending].filter(date => date < end).sort();
  for (const date of daily) {
    quotes.add(date);
    pending.delete(date);
  }
  if (quotes.size) {
    await Promise.all((["usd", "gbp"] as const).map(async currency => {
      const xml = await readSeries(currency);
      for (const date of quotes) parseObservation(xml, currency, date);
    }));
  }
  return { missing: [...pending].sort(), daily };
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
  const valid = rate.daily === undefined
    ? (credit && rate.date < date) || rate.date === referenceDay(taxPoint, rate.dayPublishedAt)
    : rate.daily === true && rate.dayPublishedAt === undefined && rate.date < businessDay(Math.floor(Date.now() / 1000)).date &&
      targetDay(Date.parse(rate.date), -1) === rate.date &&
      (credit ? rate.date <= date : rate.date === date && businessDay(taxPoint).hour >= requireReleaseFrom);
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
  const rate = parseObservation(await readSeries(currency), currency, date);
  cachedRates.set(currency, rate);
  return rate;
}

function readSeries(currency: EuroRate["currency"]) {
  const url = "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/";
  return readEcb(url + currency + ".xml");
}

function parseObservation(xml: string, currency: EuroRate["currency"], date: string) {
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
  return rate;
}

export async function loadEuroRate(currency: string, taxPoint: number, db?: InvoiceDatabase, dailyRateFallback = false): Promise<EuroRate> {
  if (currency !== "usd" && currency !== "gbp") throw new Error("Unsupported ECB currency");
  const today = businessDay(taxPoint);
  if (!today.open || today.hour < requireReleaseFrom) return fetchEuroRate(currency, today.previous, db);
  if (dailyRateFallback && today.date < businessDay(Math.floor(Date.now() / 1000)).date && !await savedPublication(db, today.date))
    return { ...await fetchEuroRate(currency, today.date, db), daily: true };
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
