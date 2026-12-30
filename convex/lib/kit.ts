// Pure rules shared by Convex functions, the seed script and the browser.
// No database or network access here, so everything is unit-testable.

export const MAX_COUNT = 99;
export const MAX_ITEMS = 80;
export const MAX_NAME = 80;
export const DAY_LIMIT = 40; // Firecrawl calls per UTC day, all users together
export const MINUTE_LIMIT = 3; // Firecrawl calls per rolling minute, all users together

export type Evidence = "exact" | "near" | "named" | "unrelated" | "none" | "hand";
export type Candidate = { name: string; quantity: number; quote: string; match: Evidence; excerpt: string };

// ---------- URL checks ----------
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_[a-z]+|ref|ref_src|_ga|srsltid)$/i;
const BLOCKED_SUFFIX = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

function privateIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export type UrlCheck = { ok: true; url: string; host: string } | { ok: false; code: string; message: string };

export function checkUrl(raw: string): UrlCheck {
  const bad = (code: string, message: string) => ({ ok: false as const, code, message });
  let s = String(raw ?? "").trim();
  if (!s) return bad("empty", "Paste a product page address.");
  if (s.length > 2000) return bad("too_long", "That address is too long.");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s;
  let u: URL;
  try { u = new URL(s); } catch { return bad("not_url", "That doesn't look like a web address."); }
  if (u.protocol !== "http:" && u.protocol !== "https:") return bad("scheme", "Only http and https pages can be read.");
  if (u.username || u.password) return bad("credentials", "Remove the login details from the address.");
  if (u.port && u.port !== "80" && u.port !== "443") return bad("port", "Use a normal public web address (no custom port).");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || host.includes(":")) return bad("private", "Use a public web address, not an IP address.");
  if (host === "localhost" || BLOCKED_SUFFIX.some((x) => host.endsWith(x))) return bad("private", "That address points to a private network.");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (privateIPv4(host)) return bad("private", "That address points to a private network.");
  } else if (!host.includes(".")) return bad("private", "That address points to a private network.");
  u.hash = "";
  u.hostname = host;
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return { ok: true, url: u.toString(), host: host.replace(/^www\./, "") };
}

// ---------- rate limits ----------
export function startOfUtcDay(now: number) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
/** callTimes: timestamps of Firecrawl calls made today (UTC). */
export function limitDecision(callTimes: number[], now: number):
  { ok: true } | { ok: false; code: "limit_minute" | "limit_day"; message: string } {
  const today = callTimes.filter((t) => t >= startOfUtcDay(now));
  if (today.length >= DAY_LIMIT)
    return { ok: false, code: "limit_day", message: `Page reading is paused for today (${DAY_LIMIT} pages read). You can still type the list yourself.` };
  if (today.filter((t) => t > now - 60_000).length >= MINUTE_LIMIT)
    return { ok: false, code: "limit_minute", message: "Too many pages in the last minute. Wait a moment or type the list yourself." };
  return { ok: true };
}

// ---------- text normalisation + quote matching ----------
export function cleanText(s: string): string {
  return String(s ?? "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ") // images -> their alt text (often the only label a product grid has)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links -> text
    .replace(/\\([\\`*_{}\[\]()#+\-.!|>~])/g, "$1") // markdown escapes
    .replace(/(\*\*|__|`)/g, "")
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const fold = (s: string) => cleanText(s).toLowerCase();
const tokens = (s: string) => fold(s).match(/[a-z0-9]+(?:\.[0-9]+)?/g) ?? [];

/** Is `quote` really on the page? exact = verbatim after cleanup; near = all its words in order within a short window. */
export function matchQuote(quote: string, markdown: string): { match: Evidence; excerpt: string } {
  const page = cleanText(markdown);
  const low = page.toLowerCase();
  const q = fold(quote);
  const around = (start: number, end: number) => {
    const a = Math.max(0, start - 60), b = Math.min(page.length, end + 60);
    return (a > 0 ? "…" : "") + page.slice(a, b) + (b < page.length ? "…" : "");
  };
  if (q.length >= 3) {
    const at = low.indexOf(q);
    if (at >= 0) return { match: "exact", excerpt: around(at, at + q.length) };
  }
  const words = tokens(quote);
  if (words.length === 0) return { match: "none", excerpt: "" };
  const windowLen = Math.max(240, q.length * 2);
  const re = /[a-z0-9]+(?:\.[0-9]+)?/g;
  const pageWords: { w: string; at: number; end: number }[] = [];
  for (let m; (m = re.exec(low)); ) pageWords.push({ w: m[0], at: m.index, end: m.index + m[0].length });
  for (let i = 0; i < pageWords.length; i++) {
    if (pageWords[i].w !== words[0]) continue;
    let k = 1, j = i + 1, last = pageWords[i];
    while (k < words.length && j < pageWords.length && pageWords[j].at - pageWords[i].at <= windowLen) {
      if (pageWords[j].w === words[k]) { k++; last = pageWords[j]; }
      j++;
    }
    if (k === words.length) return { match: "near", excerpt: around(pageWords[i].at, last.end) };
  }
  return { match: "none", excerpt: "" };
}

export function cleanName(raw: unknown): string {
  return cleanText(String(raw ?? "")).replace(/^(?:[-•*]\s+|\d{1,2}[.)]\s+)/, "").slice(0, MAX_NAME).trim();
}
export function cleanQuantity(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").match(/\d+/)?.[0]);
  if (!Number.isFinite(n)) return 1;
  return Math.min(MAX_COUNT, Math.max(1, Math.round(n)));
}

const STOP = new Set(["the", "and", "with", "for", "kit", "set", "one", "two", "pack", "pcs", "piece", "pieces", "included", "includes", "bit", "bits"]);
/** Words that identify an item: "20V MAX* batteries" -> ["20v", "max", "batteries"]. */
export const nameWords = (name: string) => tokens(name).filter((w) => w.length >= 3 && !STOP.has(w));
/** A quote only counts as proof if it mentions the item (singular/plural tolerated). */
const stem = (w: string) => w.replace(/ies$/, "y").replace(/(ch|sh|x|ss)es$/, "$1").replace(/(?<!s)s$/, "");
export function quoteNamesItem(quote: string, name: string): boolean {
  const q = new Set(tokens(quote).map(stem));
  const words = nameWords(name);
  return words.length === 0 || words.some((w) => q.has(stem(w)));
}
/** Decide how well a candidate is backed by the page. */
export function judge(name: string, quote: string, markdown: string): { match: Evidence; excerpt: string } {
  const m = quote ? matchQuote(quote, markdown) : { match: "none" as Evidence, excerpt: "" };
  if ((m.match === "exact" || m.match === "near") && quoteNamesItem(quote, name)) return m;
  const words = nameWords(name);
  if (words.length && words.join("").length >= 3) {
    const byName = matchQuote(words.join(" "), markdown);
    if (byName.match === "exact" || byName.match === "near") return { match: "named", excerpt: byName.excerpt };
  }
  if (m.match === "exact" || m.match === "near") return { match: "unrelated", excerpt: m.excerpt };
  return { match: "none", excerpt: "" };
}

/** Turn Firecrawl's JSON output + page markdown into a clean, de-duplicated candidate list. */
export function normalizeExtraction(json: any, markdown: string): { kitName: string; items: Candidate[] } {
  const list = Array.isArray(json?.included) ? json.included : [];
  const seen = new Set<string>();
  const items: Candidate[] = [];
  for (const raw of list) {
    if (items.length >= MAX_ITEMS) break;
    let name = cleanName(raw?.name);
    if (!name) continue;
    if (/^[a-z]+(\s|$)/.test(name)) name = name[0].toUpperCase() + name.slice(1); // "charger" -> "Charger", but keep "iFixit"
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const quote = cleanText(String(raw?.quote ?? "")).slice(0, 300);
    const j = judge(name, quote, markdown);
    items.push({ name, quantity: cleanQuantity(raw?.quantity), quote, match: j.match, excerpt: j.excerpt });
  }
  return { kitName: cleanName(json?.kitName) || "", items };
}

/** Ticked by default only when the page backs it up. */
export const backed = (m: Evidence) => m === "exact" || m === "near" || m === "named";

// ---------- counting rules ----------
export type Item = { id: string; name: string; expected: number };
export function rows(items: Item[], counts: Record<string, number>) {
  return items.map((it) => {
    const actual = counts[it.id] ?? 0;
    return { ...it, actual, diff: actual - it.expected };
  });
}
export const isComplete = (items: Item[], counts: Record<string, number>) => rows(items, counts).every((r) => r.diff === 0);
export function summary(items: Item[], counts: Record<string, number>) {
  const r = rows(items, counts);
  const missing = r.filter((x) => x.diff < 0).map((x) => ({ name: x.name, n: -x.diff }));
  const extra = r.filter((x) => x.diff > 0).map((x) => ({ name: x.name, n: x.diff }));
  return { missing, extra, missingUnits: missing.reduce((a, b) => a + b.n, 0), counted: r.filter((x) => x.actual > 0).length };
}
export function cleanInitials(raw: string): string | null {
  const s = String(raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{1,6}$/.test(s) ? s : null;
}
export const validCount = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT;
/** A kit goes back on the shelf only when someone other than the confirmer counted it. */
export const canConfirm = (counters: string[], reviewer: string) => counters.some((c) => c !== reviewer);
