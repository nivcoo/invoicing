import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { invoiceSchema } from "../schema.mjs";
import { sqliteDatabase } from "../src/sqlite.js";
import { collectEuroPublication, historicalRates, loadEuroRate, loadQuarterRate, toEuroMinor, validateEuroRate, type EuroRate } from "../src/exchange.js";

const usd: EuroRate = { currency: "usd", date: "2026-12-17", unitsPerEuro: "1.0711" };
const gbp: EuroRate = { currency: "gbp", date: "2026-12-17", unitsPerEuro: "0.83848" };
const instant = (text: string) => Date.parse(text) / 1000;

function series(currency: string, ...rates: EuroRate[]) {
  const rows = rates.map(({ date, unitsPerEuro }) =>
    `<Obs TIME_PERIOD="${date}" OBS_VALUE="${unitsPerEuro}" OBS_STATUS="A" OBS_CONF="F" />`);
  return `<Series FREQ="D" CURRENCY="${currency}" CURRENCY_DENOM="EUR" EXR_TYPE="SP00" EXR_SUFFIX="A" TIME_FORMAT="P1D" COLLECTION="A">
${rows.join("\n")}
</Series>`;
}

function bulletin(...dates: string[]) {
  return new Response("<rss><channel>" + dates.map((date) =>
    "<item><title>Euro foreign exchange reference rates</title><pubDate>" + date + "</pubDate>" +
      "<link>https://mid.ecb.europa.eu/rel/" + (date.includes("Mar") ? "a" : "b").repeat(32) + ".xml</link></item>",
  ).join("") + "</channel></rss>");
}

function release(summer = false) {
  return `<escb:externalMessage xmlns:escb="http://escb.ecb.int/MarketInformationDissemination">
    <escb:header><escb:releaseType>EuroForeignExchangeReferenceRates</escb:releaseType>
    <escb:publicationDateTime>${summer ? "2026-03-30T15:55:09" : "2026-12-17T15:55:05"}</escb:publicationDateTime>
    </escb:header><escb:body><escb:content>
    <fx:eurofxref type="Reference rates" refcur="EUR" refamt="1" xmlns:fx="http://escb.ecb.int/eurofxref">
      <fx:dailyrates id="${summer ? "30 March" : "17 December"} 2026">
        <fx:currency code="GBP" desc="Pound" rate="0.83848"/>
        <fx:currency code="USD" desc="Dollar" rate="1.0711"/>
      </fx:dailyrates>
    </fx:eurofxref></escb:content></escb:body></escb:externalMessage>`;
}

const published = "Thu, 17 Dec 2026 15:55:05 +0100";
const dayPublishedAt = instant(published);

test("the public release time takes precedence over the MID reference time", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-18T17:00:00Z") });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const readRelease = async () => release().replace("</escb:header>",
    "<escb:releaseDateTime>2026-12-17T15:56:05</escb:releaseDateTime></escb:header>");
  await historicalRates(db, [dayPublishedAt], { dryRun: false, readRelease });
  const after = await loadEuroRate("usd", dayPublishedAt + 60, db, true);
  assert.deepEqual(after, { ...usd, dayPublishedAt: dayPublishedAt + 60 });
});

test("daily observations only replace missing past publications when enabled and validated", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const at = instant("2025-09-19T13:51:00Z");
  const early = instant("2025-09-19T06:00:00Z");
  const date = "2025-09-19";
  const quote = { ...usd, date, unitsPerEuro: "1.1736" };
  let valid = false;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("mid.ecb.europa.eu")) return bulletin();
    const currency = url.endsWith("usd.xml") ? "USD" : "GBP";
    const xml = series(currency, { ...quote, date: "2025-09-18", unitsPerEuro: "1.1818" }, quote);
    return new Response(valid ? xml : xml.replaceAll('OBS_STATUS="A"', 'OBS_STATUS="E"'));
  });
  const options = { dryRun: false, dailyRateFallback: true };
  assert.deepEqual(await historicalRates(db, [at], { dryRun: false }), { missing: [date] });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(historicalRates(db, [at, early], options), /Invalid ECB observation/);
  valid = true;
  assert.deepEqual(await historicalRates(db, [at, at, early, dayPublishedAt], options),
    { missing: ["2026-12-17"], daily: [date] });
  const rate = await loadEuroRate("usd", at, db, true);
  assert.deepEqual(rate, { ...quote, daily: true });
  assert.equal((await loadEuroRate("usd", early, db, true)).date, "2025-09-18");
  assert.equal(sql.prepare("SELECT * FROM fiscal_ecb_publications").get(), undefined);
  await assert.rejects(loadEuroRate("usd", at, db), /Missing ECB/);
  await assert.rejects(loadEuroRate("usd", dayPublishedAt, db, true), /Missing ECB/);
  validateEuroRate(rate, "usd", at);
  validateEuroRate(rate, "usd", at + 86400, true);
  assert.throws(() => validateEuroRate(rate, "usd", early), /ECB/);
  assert.throws(() => validateEuroRate({ ...rate, dayPublishedAt: at }, "usd", at), /ECB/);
  assert.throws(() => validateEuroRate({ ...rate, date: "2025-09-20" }, "usd", at + 86400), /ECB/);
  assert.throws(() => validateEuroRate(rate, "usd", at - 86400, true), /ECB/);
});

test("historical rates reuse stored releases and local archives without contacting the ECB", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected network request"));
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const taxPoints = [
    "2026-12-17T12:59:59Z", "2026-12-17T13:00:00Z", "2026-12-17T15:00:00Z",
    "2026-03-30T12:00:00Z", "2026-03-28T15:00:00Z", "2026-04-03T15:00:00Z",
    "2026-04-06T15:00:00Z", "2026-05-01T15:00:00Z", "2026-01-01T15:00:00Z",
  ].map(instant);
  const files: string[] = [];
  const readRelease = async (date: string) => {
    files.push(date);
    return release(date === "2026-03-30");
  };
  assert.deepEqual(await historicalRates(db, taxPoints, { dryRun: true, readRelease }), { missing: [] });
  assert.deepEqual(files.sort(), ["2026-03-30", "2026-12-17"]);
  const count = () => sql.prepare("SELECT count(*) AS n FROM fiscal_ecb_publications").get()!.n;
  assert.equal(count(), 0);
  assert.deepEqual(await historicalRates(db, taxPoints, { dryRun: false, readRelease }), { missing: [] });
  assert.equal(count(), 2);
  assert.deepEqual(await historicalRates(db, taxPoints, { dryRun: false }), { missing: [] });
  assert.deepEqual(await loadEuroRate("usd", dayPublishedAt, db), { ...usd, dayPublishedAt });
  assert.equal((await loadEuroRate("gbp", instant("2026-03-30T16:00:00Z"), db, true)).dayPublishedAt,
    instant("2026-03-30T13:55:09Z"));
  assert.equal(sql.prepare("SELECT count(*) AS n FROM fiscal_documents").get()!.n, 0);
});

test("one MID index resolves duplicate tax points and reports sorted missing days even offline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const replies = [bulletin(published), new Response("<resultsCount>0</resultsCount>"), new Response(release()),
    new Response(null, { status: 503 }), new Response(null, { status: 503 })];
  const fetcher = t.mock.method(globalThis, "fetch", async () => replies.shift()!);
  const taxPoints = [dayPublishedAt, dayPublishedAt - 86400, dayPublishedAt - 86400 * 2, dayPublishedAt];
  const missing = ["2026-12-15", "2026-12-16"];
  assert.deepEqual(await historicalRates(db, taxPoints, { dryRun: false, readRelease: async () => null }), { missing });
  assert.equal(fetcher.mock.callCount(), 3);
  assert.deepEqual(await historicalRates(db, taxPoints, { dryRun: true }), { missing });
  assert.equal(fetcher.mock.callCount(), 5);
});

test("historical rates search the recent MID catalogue once and verify each timestamp against the release", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-04-04T15:00:00Z") });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const id = "a".repeat(32);
  const url = "https://mid.ecb.europa.eu/rel/" + id + ".xml";
  let searches = 0;
  let time = "15:55:01";
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
    if (path === "https://mid.ecb.europa.eu/rss/mid.xml") return bulletin();
    if (path === url) return new Response(release(true));
    assert.equal(path, "https://mid.ecb.europa.eu/searchReleases");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("SOAPAction"), '"WS_searchReleases_Binder_searchReleases"');
    assert.match(String(init.body), /<startPublicationDate>18\/02\/2026</);
    assert.match(String(init.body), /<endPublicationDate>04\/04\/2026</);
    searches++;
    return new Response("<results><releaseType>EuroForeignExchangeReferenceRates</releaseType>" +
      "<publicationDate>30/03/2026 " + time + "</publicationDate><linkToPublication>" + url +
      "</linkToPublication></results>");
  });
  const old = instant("2025-01-02T18:00:00Z");
  const recent = instant("2026-03-30T16:00:00Z");
  const points = [old, recent, recent + 1, recent + 86400];
  await assert.rejects(historicalRates(db, points, { dryRun: false }), /Invalid ECB release/);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM fiscal_ecb_publications").get()!.n, 0);
  time = "15:55:09";
  assert.deepEqual(await historicalRates(db, points, { dryRun: false }), { missing: ["2025-01-02", "2026-03-31"] });
  assert.deepEqual(await historicalRates(db, [old, recent], { dryRun: true }), { missing: ["2025-01-02"] });
  assert.equal(searches, 2);
  assert.equal((await loadEuroRate("usd", recent, db)).dayPublishedAt, instant("2026-03-30T13:55:09Z"));
});

test("malformed, future and mismatched archive releases fail before storing a quote", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected network request"));
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  for (const xml of [
    release(true), release().replace("15:55:05", "19:55:05"), release().replace("17 December", "16 December"),
    release().replace("GBP", "USD"), release().replace("0.83848", "0"), release().replace("EUR", "USD"),
    release().replace("eurofxref", "other"), release().replace("escb:header", "escb:other"),
    "<!DOCTYPE test>" + release(), release().replace("</escb:externalMessage>", ""),
  ]) {
    await assert.rejects(historicalRates(db, [dayPublishedAt], { dryRun: false, readRelease: async () => xml }), /ECB/);
  }
  await assert.rejects(historicalRates(db, [NaN], { dryRun: true }), /tax point/);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM fiscal_ecb_publications").get()!.n, 0);
});

test("the publication second selects the rate, including delayed Stripe deliveries and summer time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const xml = series("USD", { ...usd, date: "2026-03-27" }, { ...usd, date: "2026-03-30" },
    { ...usd, date: "2026-12-16", unitsPerEuro: "1.0704" }, usd);
  let downloads = 0, releases = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "manual", "Workers must inspect redirects without following them");
    assert.equal(init.cache, "no-store");
    if (url === "https://mid.ecb.europa.eu/rss/mid.xml") {
      downloads++;
      return bulletin(published, "Mon, 30 Mar 2026 15:55:09 +0200");
    }
    if (url.startsWith("https://mid.ecb.europa.eu/rel/")) {
      releases++;
      return new Response(release(url.endsWith("a".repeat(32) + ".xml")));
    }
    assert.equal(url, "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/usd.xml");
    return new Response(xml);
  });
  await collectEuroPublication(db, instant("2026-12-17T12:05:00Z"));
  assert.equal(downloads, 0);
  await collectEuroPublication(db, instant("2026-12-17T15:05:00Z"));
  await collectEuroPublication(db, instant("2026-12-17T16:05:00Z"));
  t.mock.timers.tick(60 * 86400 * 1000);
  const before = await loadEuroRate("usd", dayPublishedAt - 1, db);
  assert.deepEqual(before, { currency: "usd", date: "2026-12-16", unitsPerEuro: "1.0704", dayPublishedAt });
  const after = await loadEuroRate("usd", dayPublishedAt, db);
  assert.deepEqual(after, { ...usd, dayPublishedAt });
  assert.deepEqual(await loadEuroRate("gbp", dayPublishedAt + 1, db), { ...gbp, dayPublishedAt });
  assert.equal(downloads, 1);
  assert.equal(releases, 1);
  validateEuroRate(before, "usd", dayPublishedAt - 1);
  validateEuroRate(after, "usd", dayPublishedAt);
  assert.throws(() => validateEuroRate(after, "usd", dayPublishedAt - 1), /ECB/);
  assert.throws(() => validateEuroRate(before, "usd", dayPublishedAt), /ECB/);
  assert.deepEqual(await loadEuroRate("usd", instant("2026-12-18T07:00:00Z"), db), usd);
  assert.equal((await loadEuroRate("usd", instant("2026-03-30T13:55:08Z"), db)).date, "2026-03-27");
  assert.equal((await loadEuroRate("usd", instant("2026-03-30T13:55:09Z"), db)).date, "2026-03-30");
  assert.equal(downloads, 2);
  assert.equal(releases, 2);
});

test("invoices wait for proof of publication when the ECB bulletin is unavailable or ambiguous", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T17:00:00Z") });
  const yesterday = "Wed, 16 Dec 2026 15:55:04 +0100";
  const replies = [
    Response.redirect("https://example.test/"), new Response(null, { status: 503 }), bulletin(),
    bulletin("invalid"), bulletin(published, published), bulletin(yesterday), bulletin(yesterday),
  ];
  t.mock.method(globalThis, "fetch", async () => replies.shift()!);
  for (let remaining = replies.length; remaining > 1; remaining--)
    await assert.rejects(loadEuroRate("usd", instant("2026-12-17T15:00:00Z")), /ECB/);
  await assert.rejects(loadEuroRate("usd", instant("2026-11-17T14:58:00Z")), /Missing ECB/);
  assert.equal(replies.length, 0);
});

test("a delayed bulletin cannot select yesterday by default or leave a stale value in the database", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: dayPublishedAt * 1000 });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(await invoiceSchema(3000000001));
  const db = sqliteDatabase(sql);
  const responses = [
    bulletin("Wed, 16 Dec 2026 15:55:04 +0100"),
    ...[release(true), release().replace("15:55:05", "15:55:06"), release().replace("17 December", "16 December"),
      release().replace('refcur="EUR"', 'refcur="USD"'), release().replace("GBP", "USD"),
      release().replace("0.83848", "0")].flatMap(xml => [bulletin(published), new Response(xml)]),
    bulletin(published), new Response(release()),
  ];
  t.mock.method(globalThis, "fetch", async () => {
    const next = responses.shift();
    assert.ok(next, "unexpected ECB download");
    return next;
  });
  while (responses.length > 2) {
    await assert.rejects(loadEuroRate("usd", dayPublishedAt, db), /ECB/);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM fiscal_ecb_publications").get()!.n, 0);
  }
  t.mock.timers.tick(300_000);
  assert.deepEqual(await loadEuroRate("usd", dayPublishedAt, db), { ...usd, dayPublishedAt });
  assert.deepEqual(await loadEuroRate("gbp", dayPublishedAt, db), { ...gbp, dayPublishedAt });
  assert.deepEqual(await loadEuroRate("gbp", instant("2026-12-18T07:00:00Z"), db), gbp);
  assert.equal(responses.length, 0);
});

test("invoices use the preceding TARGET day and OSS uses the first rate from the quarter end", async (t) => {
  const xml = series("GBP", ...["2024-03-28", "2024-04-02", "2025-12-31", "2026-04-30", "2026-06-30", "2026-12-24"]
    .map(date => ({ ...gbp, date })));
  t.mock.method(globalThis, "fetch", async () => new Response(xml));
  assert.equal((await loadEuroRate("gbp", instant("2024-04-01T22:00:00Z"))).date, "2024-03-28");
  assert.equal((await loadEuroRate("gbp", instant("2026-01-01T18:00:00Z"))).date, "2025-12-31");
  assert.equal((await loadEuroRate("gbp", instant("2026-05-03T19:00:00Z"))).date, "2026-04-30");
  assert.equal((await loadEuroRate("gbp", instant("2026-12-28T07:00:00Z"))).date, "2026-12-24");
  assert.equal((await loadQuarterRate("gbp", "2024-03-31")).date, "2024-04-02");
  assert.equal((await loadQuarterRate("gbp", "2026-06-30")).date, "2026-06-30");
  await assert.rejects(loadQuarterRate("gbp", "2026-04-30"), /quarter/);
});

test("an unavailable, stale, ambiguous or mismatched feed cannot silently set an invoice rate", async (t) => {
  const at = instant("2026-12-18T08:00:00Z");
  const replies = [
    new Response(null, { status: 503 }),
    ...[series("USD", { ...usd, date: "2026-12-16" }), series("GBP", gbp), series("USD", usd, usd),
      series("USD", usd).replace('OBS_STATUS="A"', 'OBS_STATUS="M"'), series("USD", { ...usd, unitsPerEuro: "0" })]
      .map(xml => new Response(xml)),
  ];
  const fetcher = t.mock.method(globalThis, "fetch", async () => replies.shift()!);
  await assert.rejects(loadEuroRate("eur", at), /currency/);
  await assert.rejects(loadEuroRate("usd", NaN), /tax point/);
  assert.equal(fetcher.mock.callCount(), 0);
  const count = replies.length;
  for (let i = 0; i < count; i++) await assert.rejects(loadEuroRate("usd", at), /ECB/);
});

test("retained exchange rates must match the sale, a later credit keeps the original rate", () => {
  const at = instant("2026-12-17T16:00:00Z");
  validateEuroRate({ ...usd, dayPublishedAt }, "usd", at);
  assert.throws(() => validateEuroRate(usd, "usd", at), /ECB/);
  validateEuroRate(usd, "usd", at + 86400 * 50, true);
  assert.throws(() => validateEuroRate({ ...usd, dayPublishedAt }, "usd", dayPublishedAt - 1, true), /ECB/);
  assert.throws(() => validateEuroRate(usd, "gbp", at), /ECB/);
  assert.throws(() => validateEuroRate(usd, "usd", at + 86400), /ECB/);
  assert.throws(() => validateEuroRate(usd, "usd", at - 86400, true), /ECB/);
  assert.throws(() => validateEuroRate({ ...usd, date: "2026-02-31" }, "usd", at, true), /ECB/);
});

test("minor units divide by foreign units per euro with exact signed rounding", () => {
  assert.equal(toEuroMinor(899), 899);
  assert.equal(toEuroMinor(10711, usd), 10000);
  assert.equal(toEuroMinor(-83848, gbp), -100000);
  assert.equal(toEuroMinor(3, { ...gbp, unitsPerEuro: "1.2" }), 3);
  assert.equal(toEuroMinor(-3, { ...gbp, unitsPerEuro: "1.2" }), -3);
  assert.equal(toEuroMinor(8999999999999999, usd), 8402576790215665);
  assert.throws(() => toEuroMinor(Number.MAX_SAFE_INTEGER, gbp), /range/);
  assert.throws(() => toEuroMinor(0.01), /amount/);
  for (const unitsPerEuro of ["", "0", "0.00", "-1", "1.2e2", "1,23", "1.000000001"])
    assert.throws(() => toEuroMinor(12, { ...gbp, unitsPerEuro }), /ECB/);
});
