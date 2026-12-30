// Small pure helpers for the screens. Tested in test/helpers.test.js.

export const ACTIVE_MS = 3 * 60_000; // a kit counts as "being counted" for 3 minutes after the last tap

/** "20V MAX* Compact Drill/Driver Kit with (2) Batteries" -> "20V MAX* Compact Drill/Driver" */
export function toolNameGuess(kitName) {
  const s = String(kitName || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const cut = s.replace(/\s*[-–,(]?\s*\bkit\b.*$/i, "").trim();
  return (cut.length >= 3 ? cut : s).slice(0, 80);
}

const firstWord = (name) => String(name).replace(/[®™©]/g, "").trim().split(/\s+/)[0].toLowerCase();

const commonPrefix = (names) => {
  const split = names.map((n) => String(n).trim().split(/\s+/));
  const out = [];
  for (let i = 0; i < split[0].length; i++) {
    const w = split[0][i];
    if (split.every((s) => s[i] === w) && !/\d/.test(w)) out.push(w); else break;
  }
  return out.join(" ");
};

/** Long lists (e.g. 64 bits) are grouped by their first word so counting on a phone stays manageable.
 *  Runs of one item go into a single "Other" group at the end. */
export function groupItems(items, min = 16) {
  if (items.length < min) return [{ label: null, items }];
  const raw = [];
  for (const it of items) {
    const key = firstWord(it.name);
    const last = raw.at(-1);
    if (last && last.key === key) last.items.push(it);
    else raw.push({ key, items: [it] });
  }
  const out = [], other = [];
  for (const g of raw) {
    if (g.items.length > 1) out.push({ label: commonPrefix(g.items.map((i) => i.name)) || g.items[0].name.split(/\s+/)[0], items: g.items });
    else other.push(...g.items);
  }
  if (other.length) out.push({ label: "Other", items: other });
  return out;
}

/** Shelf status for a kit summary: ready / counting / missing N / extra N / needs second check. */
export function statusOf(k, now) {
  if (k.status === "ready") return { kind: "ready", label: "Ready", detail: k.reviewer ? "Checked by " + k.reviewer : "" };
  const names = (list) => list.slice(0, 2).map((m) => m.name).join(", ") + (list.length > 2 ? ` +${list.length - 2}` : "");
  const extraUnits = (k.extra || []).reduce((a, b) => a + b.n, 0);
  if (k.lastCountAt && now - k.lastCountAt < ACTIVE_MS)
    return { kind: "counting", label: "Counting", detail: k.missingUnits ? `${k.missingUnits} not found yet` : extraUnits ? `${extraUnits} extra` : "All matched so far" };
  if (k.missingUnits > 0) return { kind: "missing", label: `Missing ${k.missingUnits}`, detail: names(k.missing) };
  if (extraUnits > 0) return { kind: "missing", label: `Extra ${extraUnits}`, detail: names(k.extra) };
  return { kind: "check", label: "Needs 2nd check", detail: "All counted" };
}

/** Headline for the kit page band. */
export function gapLabel(s) {
  const extraUnits = s.extra.reduce((a, b) => a + b.n, 0);
  if (s.missingUnits && extraUnits) return `Missing ${s.missingUnits} · extra ${extraUnits}`;
  if (s.missingUnits) return `Missing ${s.missingUnits}`;
  if (extraUnits) return `Extra ${extraUnits}`;
  return "All counted";
}

export function clock(at) {
  const d = new Date(at);
  const today = new Date();
  const hm = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === today.toDateString() ? hm : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " " + hm;
}

/** Link that scrolls to and highlights the quote on the product page (Text Fragments), when the browser supports it. */
export function textFragmentLink(url, quote) {
  if (!quote) return url;
  const enc = (s) => encodeURIComponent(s).replace(/-/g, "%2D").replace(/,/g, "%2C");
  const words = quote.replace(/\s+/g, " ").trim().split(" ");
  const frag = words.length > 8 ? enc(words.slice(0, 4).join(" ")) + "," + enc(words.slice(-3).join(" ")) : enc(words.join(" "));
  return url.replace(/#.*$/, "") + "#:~:text=" + frag;
}
