// Pure-function tests: run with `node --test test/*.test.mjs` (Node 22.6+ strips TypeScript types).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  checkUrl, limitDecision, startOfUtcDay, matchQuote, normalizeExtraction, cleanText, cleanQuantity,
  summary, isComplete, canConfirm, cleanInitials, DAY_LIMIT, MINUTE_LIMIT, judge, quoteNamesItem, backed,
} from "../convex/lib/kit.ts";
import { toolNameGuess, groupItems, statusOf, gapLabel, textFragmentLink, ACTIVE_MS } from "../src/view-helpers.js";

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8")).data;

test("URL check: accepts public http(s), strips tracking and hash", () => {
  const r = checkUrl("www.dewalt.com/product/dcd771c2?utm_source=x&color=y#reviews");
  assert.equal(r.ok, true);
  assert.equal(r.url, "https://www.dewalt.com/product/dcd771c2?color=y");
  assert.equal(r.host, "dewalt.com");
  assert.equal(checkUrl("https://8.8.8.8/x").ok, true);
});

test("URL check: rejects private, local, odd schemes, ports and credentials", () => {
  const bad = {
    "http://localhost:80/": "private", "http://app.localhost/": "private", "http://127.0.0.1/": "private",
    "http://2130706433/": "private", "http://0x7f.0.0.1/": "private", "http://10.1.2.3/": "private",
    "http://172.20.0.1/": "private", "http://192.168.0.10/": "private", "http://169.254.169.254/latest/meta-data": "private",
    "http://100.64.0.1/": "private", "http://[::1]/": "private", "http://[fd00::1]/": "private", "http://printer.local/": "private",
    "http://intranet/": "private", "ftp://example.com/": "scheme", "file:///etc/passwd": "scheme", "javascript:alert(1)": "scheme",
    "https://example.com:8443/": "port", "https://user:pw@example.com/": "credentials", "": "empty", "http://": "not_url",
  };
  for (const [u, code] of Object.entries(bad)) assert.equal(checkUrl(u).code, code, u);
});

test("limits: 3 per minute and 40 per UTC day, counted across everyone", () => {
  const now = Date.UTC(2027, 0, 2, 12, 0, 0);
  assert.equal(limitDecision([], now).ok, true);
  const minute = Array.from({ length: MINUTE_LIMIT }, (_, i) => now - i * 1000);
  assert.equal(limitDecision(minute, now).code, "limit_minute");
  assert.equal(limitDecision(minute.map((t) => t - 61_000), now).ok, true);
  const day = Array.from({ length: DAY_LIMIT }, (_, i) => startOfUtcDay(now) + i * 60_000);
  assert.equal(limitDecision(day, now).code, "limit_day");
  // yesterday's calls don't count
  assert.equal(limitDecision(day.map((t) => t - 86_400_000), now).ok, true);
});

test("text cleanup undoes markdown escapes, links and typographic punctuation", () => {
  assert.equal(cleanText("20V MAX\\* [batteries](https://x.y) \u2011 \u201Cok\u201D\u00A0 **bold**"), '20V MAX* batteries - "ok" bold');
  assert.equal(cleanQuantity("(2)"), 2);
  assert.equal(cleanQuantity(0), 1);
  assert.equal(cleanQuantity(400), 99);
  assert.equal(cleanQuantity("a pair"), 1);
});

test("quote check against real page text: exact, near and not found", () => {
  const d = fixture("dewalt");
  assert.equal(matchQuote("this kit includes (2) 20V MAX* batteries", d.markdown).match, "exact");
  assert.match(matchQuote("a durable storage bag for portability", d.markdown).excerpt, /storage bag/);
  assert.equal(matchQuote("includes a hard case and 2 drill bits", d.markdown).match, "none");
  const m = fixture("mako");
  assert.equal(matchQuote("Flathead 1.0 mm", m.markdown).match, "exact"); // "6 × Flathead\n\n1.0 mm"
  assert.equal(matchQuote("Flathead 3.0 mm", m.markdown).match, "near"); // same list, words apart
  assert.equal(matchQuote("Pentalobe P9", m.markdown).match, "none");
});

test("normalisation: cleans names, keeps quantities, drops blanks and duplicates, caps length", () => {
  const d = fixture("dewalt");
  const r = normalizeExtraction(d.json, d.markdown);
  assert.equal(r.kitName, "20V MAX* Compact Drill/Driver Kit with (2) Batteries");
  assert.deepEqual(r.items.map((i) => [i.name, i.quantity, i.match]), [
    ["20V MAX* batteries", 2, "exact"], ["Charger", 1, "exact"], ["Durable storage bag", 1, "exact"],
  ]);
  const messy = normalizeExtraction({
    kitName: " Kit ", included: [
      { name: "- charger", quantity: "1", quote: "a charger" }, { name: "Charger", quantity: 3, quote: "x" },
      { name: "   ", quantity: 1, quote: "" }, { name: "Bag", quantity: -4 }, { name: "x".repeat(200), quantity: 1, quote: "nope" },
    ],
  }, "This kit comes with a charger.");
  assert.deepEqual(messy.items.map((i) => [i.name.length > 20 ? "long" : i.name, i.quantity, i.match]), [
    ["Charger", 1, "exact"], ["Bag", 1, "none"], ["long", 1, "none"],
  ]);
  assert.equal(messy.items[2].name.length, 80);
  assert.deepEqual(normalizeExtraction(null, "").items, []);
  const many = normalizeExtraction({ included: Array.from({ length: 120 }, (_, i) => ({ name: "Bit " + i, quantity: 1, quote: "" })) }, "");
  assert.equal(many.items.length, 80);
});

test("counting rules: missing and extra by name, second person", () => {
  const items = [{ id: "i1", name: "Battery", expected: 2 }, { id: "i2", name: "Charger", expected: 1 }];
  const s = summary(items, { i1: 1, i2: 2 });
  assert.deepEqual(s.missing, [{ name: "Battery", n: 1 }]);
  assert.deepEqual(s.extra, [{ name: "Charger", n: 1 }]);
  assert.equal(isComplete(items, { i1: 2, i2: 1 }), true);
  assert.equal(canConfirm(["JS"], "JS"), false);
  assert.equal(canConfirm(["JS"], "LK"), true);
  assert.equal(canConfirm(["JS", "LK"], "LK"), true);
  assert.equal(canConfirm([], "LK"), false);
  assert.equal(cleanInitials(" js "), "JS");
  assert.equal(cleanInitials("J S"), null);
});

test("view helpers: tool name guess, grouping of long kits, shelf status, text fragment", () => {
  assert.equal(toolNameGuess("20V MAX* Compact Drill/Driver Kit with (2) Batteries"), "20V MAX* Compact Drill/Driver");
  assert.equal(toolNameGuess("Mako Driver Kit - 64 Precision Bits"), "Mako Driver");
  const d = fixture("mako");
  const items = normalizeExtraction(d.json, d.markdown).items.map((c, i) => ({ id: "i" + i, name: c.name, expected: 1 }));
  const groups = groupItems(items);
  assert.ok(groups.find((g) => g.label === "Hex").items.length === 11);
  assert.equal(groups.reduce((a, g) => a + g.items.length, 0), items.length);
  assert.equal(groupItems(items.slice(0, 5))[0].label, null);
  const now = 10_000_000;
  assert.equal(statusOf({ status: "ready", reviewer: "LK" }, now).label, "Ready");
  assert.equal(statusOf({ status: "open", lastCountAt: now - 1000, missingUnits: 1, missing: [], extra: [] }, now).kind, "counting");
  assert.equal(statusOf({ status: "open", lastCountAt: now - ACTIVE_MS - 1, missingUnits: 2, missing: [{ name: "Bit", n: 2 }], extra: [] }, now).label, "Missing 2");
  assert.equal(statusOf({ status: "open", lastCountAt: 0, missingUnits: 0, missing: [], extra: [] }, now).kind, "check");
  assert.equal(gapLabel({ missingUnits: 1, extra: [{ name: "x", n: 2 }] }), "Missing 1 · extra 2");
  assert.equal(textFragmentLink("https://a.com/p#x", "a durable storage bag"), "https://a.com/p#:~:text=a%20durable%20storage%20bag");
});

test("proof must name the item; otherwise fall back to the item name on the page", () => {
  const page = "Every tool is specially designed. Kit contents: Anti-Static Wrist Strap, Metal Spudger, Jimmy.";
  // quote is on the page but says nothing about the item
  assert.equal(judge("iFixit Opening Picks", "Every tool is specially designed.", page).match, "unrelated");
  // no quote, but the name itself is on the page
  const n = judge("Metal Spudger", "", page);
  assert.equal(n.match, "named");
  assert.match(n.excerpt, /Metal Spudger/);
  // nothing anywhere
  assert.equal(judge("Hard case", "comes with a hard case", page).match, "none");
  assert.equal(quoteNamesItem("this kit includes (2) 20V MAX* batteries, a charger", "Charger"), true);
  assert.equal(quoteNamesItem("(1) battery, charger and tool bag", "Tool Bag"), true);
  assert.equal(quoteNamesItem("includes two batteries", "Battery"), true);
  assert.deepEqual(["exact", "near", "named", "unrelated", "none", "hand"].map(backed), [true, true, true, false, false, false]);
  // capitalisation keeps brand casing
  const r = normalizeExtraction({ included: [{ name: "iFixit Opening Picks", quantity: 1, quote: "" }, { name: "charger", quantity: 1, quote: "" }] }, "");
  assert.deepEqual(r.items.map((i) => i.name), ["iFixit Opening Picks", "Charger"]);
});
