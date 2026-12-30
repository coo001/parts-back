import "./style.css";
import { html, render, nothing } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { repeat } from "lit-html/directives/repeat.js";
import { unsafeSVG } from "lit-html/directives/unsafe-svg.js";
import { ConvexClient } from "convex/browser";
import qrcode from "qrcode-generator";
import { api } from "../convex/_generated/api.js";
import { summary, cleanInitials, checkUrl, backed } from "../convex/lib/kit.ts";
import { toolNameGuess, groupItems, statusOf, gapLabel, clock, textFragmentLink } from "./view-helpers.js";

const CONVEX_URL = import.meta.env.VITE_CONVEX_URL;
const client = new ConvexClient(CONVEX_URL, { unsavedChangesWarning: false });
const SAVED = [
  { label: "DeWalt DCD771C2", url: "https://www.dewalt.com/product/dcd771c2/20v-max-12-cordless-drill-driver-kit-compact" },
  { label: "Makita XFD131", url: "https://www.makitatools.com/products/details/XFD131" },
  { label: "iFixit Mako", url: "https://www.ifixit.com/products/mako-driver-kit-64-precision-bits" },
];

// ---------------- state ----------------
const S = {
  route: { name: "shelf" },
  me: localStorage.getItem("pb-initials") || "",
  conn: { online: false, everConnected: false },
  shelf: null, // kits.list
  kit: null, // kits.get for current route
  kitCode: null,
  pending: new Map(), // itemId -> { to, opId }
  conflicts: new Map(), // itemId -> message
  notice: null, // { kind, text }
  urlInput: "",
  urlError: "",
  draft: null, // builder state
  askInitials: null, // { then: fn }
  confirmBusy: false,
  confirmError: "",
  copied: false,
};
let unsubKit = null;
const opId = () => crypto.randomUUID?.() ?? "op-" + Math.random().toString(36).slice(2) + Date.now();
const update = () => render(view(), document.querySelector("#app"));

client.onUpdate(api.kits.list, {}, (rows) => { S.shelf = rows; update(); });
// The socket can take a while to notice a dead network, so the browser's own online flag counts too.
let wsUp = false;
const syncConn = () => {
  const online = wsUp && navigator.onLine !== false;
  if (online) S.conn.everConnected = true;
  if (online !== S.conn.online) { S.conn.online = online; update(); }
};
client.subscribeToConnectionState?.((c) => { wsUp = c.isWebSocketConnected; syncConn(); });
window.addEventListener("offline", syncConn);
window.addEventListener("online", syncConn);

// ---------------- routing ----------------
function parseRoute() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = h.split("?");
  const kit = path.match(/^\/kit\/([a-z0-9-]{1,40})$/);
  if (kit) return { name: "kit", code: kit[1] };
  if (path === "/new") return { name: "new", url: new URLSearchParams(qs || "").get("u") || "" };
  return { name: "shelf" };
}
function go(hash) { if (location.hash === hash) onRoute(); else location.hash = hash; }
function onRoute() {
  const r = parseRoute();
  S.route = r; S.notice = null;
  if (r.name === "kit") {
    if (S.kitCode !== r.code) {
      unsubKit?.(); S.kit = undefined; S.kitCode = r.code; S.pending.clear(); S.conflicts.clear();
      unsubKit = client.onUpdate(api.kits.get, { code: r.code }, (k) => {
        // a new round or a confirmation makes older messages wrong; drop them
        if (S.kit && k && (S.kit.status !== k.status || S.kit.round !== k.round)) { S.notice = null; S.confirmError = ""; S.conflicts.clear(); }
        else if (S.kit && k && S.kit.version !== k.version) S.confirmError = "";
        S.kit = k; update();
      });
    }
  } else { unsubKit?.(); unsubKit = null; S.kitCode = null; S.kit = null; }
  if (r.name === "new" && (!S.draft || S.draft.url !== r.url)) startDraft(r.url);
  update();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", onRoute);

// ---------------- initials ----------------
function withInitials(fn) {
  if (cleanInitials(S.me)) return fn();
  S.askInitials = { then: fn, value: "" }; update();
  setTimeout(() => document.querySelector("#initials-input")?.focus(), 30);
}
function saveInitials(raw) {
  const v = cleanInitials(raw);
  if (!v) return false;
  S.me = v; localStorage.setItem("pb-initials", v);
  const then = S.askInitials?.then; S.askInitials = null; update(); then?.();
  return true;
}

// ---------------- builder ----------------
function startDraft(url) {
  if (!url) { S.draft = manualDraft(""); return; }
  const chk = checkUrl(url);
  if (!chk.ok) { S.draft = { url, phase: "error", error: chk.message, items: [], name: "" }; return; }
  S.draft = { url, phase: "reading", started: Date.now(), items: [], name: "", host: chk.host };
  const timer = setInterval(() => (S.draft?.phase === "reading" ? update() : clearInterval(timer)), 1000);
  client.action(api.extract.fromUrl, { url }).then((r) => {
    if (S.draft?.url !== url) return;
    if (!r.ok) { S.draft = { ...manualDraft(url), phase: "manual", error: r.message, code: r.code, host: chk.host }; update(); return; }
    S.draft = {
      url: r.url, phase: "review", host: chk.host, cached: r.cached, fetchedAt: r.fetchedAt, pageTitle: r.pageTitle,
      name: r.kitName, toolGuess: toolNameGuess(r.kitName),
      items: r.items.map((c, i) => ({ key: "c" + i, name: c.name, qty: c.quantity, quote: c.quote, match: c.match, excerpt: c.excerpt, on: backed(c.match) })),
    };
    update();
  }).catch((e) => {
    if (S.draft?.url !== url) return;
    S.draft = { ...manualDraft(url), phase: "manual", error: "Couldn't reach the server: " + e.message, host: chk.host }; update();
  });
}
function manualDraft(url) {
  return { url, phase: "manual", name: "", items: [{ key: "m" + Date.now(), name: "", qty: 1, match: "hand", on: true }] };
}
function addItem(name = "", top = false) {
  const it = { key: "m" + Date.now() + Math.random(), name, qty: 1, match: "hand", on: true };
  S.draft.items = top ? [it, ...S.draft.items] : [...S.draft.items, it];
  update();
  if (!name) setTimeout(() => [...document.querySelectorAll(".cand input.name")].at(top ? 0 : -1)?.focus(), 30);
}
async function saveKit() {
  const d = S.draft;
  const chosen = d.items.filter((i) => i.on && i.name.trim());
  if (!d.name.trim() || chosen.length === 0) return;
  withInitials(async () => {
    d.saving = true; d.saveError = ""; update();
    try {
      const r = await client.mutation(api.kits.create, {
        name: d.name, sourceUrl: d.phase === "review" ? d.url : undefined, actor: S.me, opId: opId(),
        items: chosen.map((i) => ({ name: i.name, expected: i.qty, quote: i.match !== "hand" && i.quote ? i.quote : undefined })),
      });
      d.saving = false;
      if (!r.ok) { d.saveError = r.message; update(); return; }
      S.draft = null;
      go("#/kit/" + r.code);
      S.notice = { kind: "ok", text: "Kit saved. Stick the QR code on the box." };
      update();
    } catch (e) { d.saving = false; d.saveError = e.message; update(); }
  });
}

// ---------------- counting ----------------
const shown = (k, id) => (S.pending.has(id) ? S.pending.get(id).to : k.counts[id] ?? 0);
function bump(item, delta) {
  const k = S.kit;
  withInitials(async () => {
    const from = shown(k, item.id), to = from + delta;
    if (to < 0 || to > 99) return;
    const op = opId();
    S.pending.set(item.id, { to, opId: op }); S.conflicts.delete(item.id); update();
    try {
      const r = await client.mutation(api.kits.setCount, { code: k.code, itemId: item.id, to, expectedFrom: from, actor: S.me, opId: op });
      if (S.pending.get(item.id)?.opId === op) S.pending.delete(item.id);
      if (!r.ok) {
        if (r.code === "conflict") { S.pending.delete(item.id); S.conflicts.set(item.id, r.message); }
        else S.notice = { kind: "err", text: r.message };
      }
    } catch (e) { S.pending.delete(item.id); S.notice = { kind: "err", text: e.message }; }
    update();
  });
}
function startCount() {
  withInitials(async () => {
    const r = await client.mutation(api.kits.startCount, { code: S.kit.code, actor: S.me, opId: opId() });
    if (!r.ok) S.notice = { kind: "err", text: r.message };
    update();
  });
}
function confirmKit() {
  withInitials(async () => {
    S.confirmBusy = true; S.confirmError = ""; update();
    const r = await client.mutation(api.kits.confirm, { code: S.kit.code, reviewer: S.me, expectedVersion: S.kit.version, opId: opId() });
    S.confirmBusy = false;
    S.confirmError = r.ok ? "" : r.message;
    update();
  });
}

// ---------------- views ----------------
const view = () => html`
  <div class="tape" aria-hidden="true"></div>
  <header class="top">
    <a class="mark" href="#/" @click=${() => go("#/")}>PARTS<span>/</span>BACK</a>
    ${connChip()}
  </header>
  ${S.route.name === "kit" ? kitView() : S.route.name === "new" ? builderView() : shelfView()}
  ${S.askInitials ? initialsSheet() : nothing}
`;

function connChip() {
  const waiting = S.pending.size;
  if (!S.conn.online && S.conn.everConnected)
    return html`<span class="conn off" role="status">Offline${waiting ? html` · ${waiting} waiting` : ""}</span>`;
  if (!S.conn.everConnected) return html`<span class="conn wait" role="status">Connecting…</span>`;
  return html`<span class="conn on" role="status"><i></i>Live${waiting ? html` · sending ${waiting}` : ""}</span>`;
}

function shelfView() {
  const submit = (e) => {
    e.preventDefault();
    const chk = checkUrl(S.urlInput);
    if (!chk.ok) { S.urlError = chk.message; update(); return; }
    S.urlError = ""; go("#/new?u=" + encodeURIComponent(chk.url));
  };
  return html`
  <main class="shelf">
    <section class="hero">
      <p class="eyebrow">Return desk for shared tool kits</p>
      <h1>Every kit goes back <mark>complete.</mark></h1>
      <p class="lede">Paste a tool's product page. You get the list of what belongs in the box, each line backed by the page's own words. When the box comes back, two people count it on two phones.</p>
      <form class="paste" @submit=${submit}>
        <label for="url" class="sr">Product page address</label>
        <input id="url" type="url" inputmode="url" autocomplete="off" placeholder="Paste a product page link"
          .value=${live(S.urlInput)} @input=${(e) => { S.urlInput = e.target.value; if (S.urlError) { S.urlError = ""; update(); } }} />
        <button class="primary" type="submit">Build the list <span aria-hidden="true">→</span></button>
      </form>
      ${S.urlError ? html`<p class="err" role="alert">${S.urlError}</p>` : nothing}
      <p class="try">Saved pages, no wait:
        ${SAVED.map((s) => html`<a href=${"#/new?u=" + encodeURIComponent(s.url)}>${s.label}</a>`)}
        <span class="or">or</span> <a href="#/new">type a list</a>
      </p>
    </section>

    <section class="rack" aria-labelledby="shelf-h">
      <div class="rack-head"><h2 id="shelf-h">The shelf</h2><span>${S.shelf ? S.shelf.length + " kits" : ""}</span></div>
      ${S.shelf === null ? html`<div class="bin skeleton"></div><div class="bin skeleton"></div>` :
        html`<ul class="bins">${repeat(S.shelf, (k) => k.code, binView)}</ul>`}
    </section>

    <section class="how" aria-label="How it works">
      <ol>
        <li><b>01</b><span>Paste a link. <a href="https://firecrawl.dev" target="_blank" rel="noopener">Firecrawl</a> reads the page; every item shows the sentence it came from.</span></li>
        <li><b>02</b><span>Fix names and numbers, add the tool itself, save. The kit gets a link and a QR code.</span></li>
        <li><b>03</b><span>On return, scan and count. Two phones stay in sync; a second person signs it back onto the shelf.</span></li>
      </ol>
    </section>
    ${footer()}
  </main>`;
}

function binView(k) {
  const st = statusOf(k, Date.now());
  return html`<li><a class="bin" href=${"#/kit/" + k.code}>
    <span class="bin-code">${k.code.toUpperCase()}</span>
    <span class="bin-name">${k.name}</span>
    <span class="bin-meta">${k.items} items · ${k.units} pieces${k.host ? " · " + k.host : ""}${k.example ? html` · <em>example</em>` : nothing}</span>
    <span class=${"tag " + st.kind}>${st.label}</span>
    ${st.detail ? html`<span class="bin-detail">${st.detail}</span>` : nothing}
  </a></li>`;
}

function footer() {
  return html`<footer class="foot">
    <p>Built for Build Break with <a href="https://convex.dev" target="_blank" rel="noopener">Convex</a> (database, live sync, server rules) and <a href="https://firecrawl.dev" target="_blank" rel="noopener">Firecrawl</a> (reads product pages).</p>
    <p>Page reading is capped at 40 pages a day and 3 a minute for everyone; a link that was read before is reused. No sign-in: initials are labels, not accounts.</p>
  </footer>`;
}

function builderView() {
  const d = S.draft;
  if (!d) return nothing;
  const back = html`<a class="back" href="#/">← Shelf</a>`;
  if (d.phase === "reading") {
    const s = Math.floor((Date.now() - d.started) / 1000);
    return html`<main class="build">${back}
      <p class="eyebrow">Reading ${d.host}</p>
      <h1 class="h-mid">Looking for what's in the box…</h1>
      <div class="reading" role="status">
        <div class="bar"><i></i></div>
        <p>Firecrawl is reading the page. Usually 10–30 seconds. <span class="mono">${s}s</span></p>
      </div>
      <div class="cand skeleton"></div><div class="cand skeleton"></div><div class="cand skeleton"></div>
    </main>`;
  }
  if (d.phase === "error") return html`<main class="build">${back}<h1 class="h-mid">Can't read that link</h1><p class="err" role="alert">${d.error}</p><p><a class="btn" href="#/new">Type the list instead</a></p></main>`;

  const chosen = d.items.filter((i) => i.on && i.name.trim());
  const pieces = chosen.reduce((a, b) => a + b.qty, 0);
  const counts = { exact: 0, near: 0, none: 0 };
  for (const i of d.items) {
    if (i.match === "exact") counts.exact++;
    else if (i.match === "near" || i.match === "named") counts.near++;
    else if (i.match !== "hand") counts.none++;
  }
  const hasTool = d.toolGuess && d.items.some((i) => i.name.trim().toLowerCase() === d.toolGuess.toLowerCase());
  return html`<main class="build">${back}
    ${d.phase === "review" ? html`
      <p class="eyebrow">From <a href=${d.url} target="_blank" rel="noopener">${d.host} ↗</a> · ${d.cached ? "saved result from " + new Date(d.fetchedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", no new call" : "read just now by Firecrawl"}</p>
      <h1 class="h-mid">Check the list before you save it.</h1>
      <p class="lede small">The page says these come in the box. ${counts.exact} quoted word for word${counts.near ? `, ${counts.near} matched by words on the page` : ""}${counts.none ? `, ${counts.none} without proof (left unticked)` : ""}. Nothing is saved until you press Save kit.</p>`
    : html`
      <p class="eyebrow">${d.host ? "Typing it in · " + d.host : "Typing it in"}</p>
      <h1 class="h-mid">Write the list by hand.</h1>
      ${d.error ? html`<p class="warn" role="status">${d.error}</p>` : nothing}`}

    <label class="field">Kit name
      <input type="text" maxlength="80" placeholder="e.g. Drill kit 3" .value=${live(d.name)} @input=${(e) => { d.name = e.target.value; update(); }} />
    </label>

    ${d.phase === "review" && d.toolGuess && !hasTool ? html`
      <div class="suggest">
        <p><b>Add the tool itself?</b> The page lists what comes with it, not the tool, so it isn't on the list yet.</p>
        <button class="ghost" @click=${() => addItem(d.toolGuess, true)}>+ ${d.toolGuess}</button>
      </div>` : nothing}

    <ul class="cands">${repeat(d.items, (i) => i.key, (i) => candView(d, i))}</ul>
    <button class="ghost add" @click=${() => addItem()}>+ Add an item</button>

    <div class="savebar">
      ${d.saveError ? html`<p class="err" role="alert">${d.saveError}</p>` : nothing}
      <button class="primary big" ?disabled=${!d.name.trim() || chosen.length === 0 || d.saving} @click=${saveKit}>
        ${d.saving ? "Saving…" : html`Save kit <span class="mono">· ${chosen.length} items, ${pieces} pieces</span>`}
      </button>
    </div>
  </main>`;
}

const EVIDENCE = {
  exact: ["ok", "Quoted on page"],
  near: ["near", "Words found on page"],
  named: ["near", "Name found on page"],
  unrelated: ["no", "Quote doesn't name it"],
  none: ["no", "Not found on page"],
  hand: ["hand", "Added by hand"],
};
function candView(d, i) {
  const [cls, label] = EVIDENCE[i.match];
  return html`<li class=${"cand " + (i.on ? "" : "off")}>
    <div class="cand-row">
      <input type="checkbox" class="tick" aria-label=${"Include " + (i.name || "item")} .checked=${live(i.on)} @change=${(e) => { i.on = e.target.checked; update(); }} />
      <input type="text" class="name" maxlength="80" placeholder="Item name" aria-label="Item name" .value=${live(i.name)} @input=${(e) => { i.name = e.target.value; update(); }} />
      <div class="qty" role="group" aria-label="Quantity">
        <button aria-label="One fewer" @click=${() => { i.qty = Math.max(1, i.qty - 1); update(); }}>−</button>
        <span class="mono">${i.qty}</span>
        <button aria-label="One more" @click=${() => { i.qty = Math.min(99, i.qty + 1); update(); }}>+</button>
      </div>
      ${i.match === "hand" ? html`<button class="x" aria-label="Remove item" @click=${() => { d.items = d.items.filter((x) => x !== i); update(); }}>×</button>` : nothing}
    </div>
    <div class="proof">
      <span class=${"ev " + cls}>${label}</span>
      ${i.quote ? html`<q>${i.quote}</q>` : nothing}
      ${backed(i.match) ? html`<a href=${textFragmentLink(d.url, i.match === "exact" ? i.quote : i.match === "named" ? i.name : null)} target="_blank" rel="noopener">source ↗</a>` : nothing}
    </div>
    ${(i.match === "near" || i.match === "named") && i.excerpt ? html`<p class="excerpt">Page text: ${i.excerpt}</p>` : nothing}
  </li>`;
}

function kitView() {
  const k = S.kit;
  if (k === undefined) return html`<main class="kit"><a class="back" href="#/">← Shelf</a><div class="sign skeleton"></div><div class="row skeleton"></div><div class="row skeleton"></div></main>`;
  if (k === null) return html`<main class="kit"><a class="back" href="#/">← Shelf</a><h1 class="h-mid">No kit with code “${S.kitCode}”.</h1><p><a class="btn" href="#/">Back to the shelf</a></p></main>`;
  const counts = Object.fromEntries(k.items.map((it) => [it.id, shown(k, it.id)]));
  const s = summary(k.items, counts);
  const complete = s.missing.length === 0 && s.extra.length === 0;
  const bandKind = !open_(k) ? "ready" : complete ? "check" : "missing";
  const link = location.origin + location.pathname + "#/kit/" + k.code;
  const open = k.status === "open";
  return html`<main class="kit">
    <a class="back" href="#/">← Shelf</a>
    <section class="sign">
      <span class="sign-code">KIT ${k.code.toUpperCase()}</span>
      <h1 class="h-mid">${k.name}</h1>
      <p class="sign-meta">${k.items.length} items · ${k.items.reduce((a, b) => a + b.expected, 0)} pieces
        ${k.sourceUrl ? html` · <a href=${k.sourceUrl} target="_blank" rel="noopener">${new URL(k.sourceUrl).hostname.replace(/^www\./, "")} ↗</a>` : nothing}
        ${k.example ? html` · <em>Example kit, built from the real product page</em>` : nothing}</p>
    </section>

    <section class=${"band " + bandKind} aria-live="polite">
      <strong>${open ? gapLabel(s) : "On the shelf"}</strong>
      <span>${open ? (complete ? "Needs a second person to confirm." : listGaps(s)) : k.reviewer ? "Complete, checked by " + k.reviewer + "." : "Complete."}</span>
    </section>
    ${!S.conn.online && S.conn.everConnected ? html`<p class="warn" role="status"><b>No signal.</b> Your taps stay on this phone and are sent when it's back. Keep this page open.</p>` : nothing}
    ${S.notice ? html`<p class=${S.notice.kind === "err" ? "err" : "okmsg"} role="alert">${S.notice.text}</p>` : nothing}

    <div class="kit-grid">
      <div>
        <div class="you">
          ${S.me ? html`Counting as <b>${S.me}</b> <button class="link" @click=${() => { S.askInitials = { then: null, value: S.me }; update(); }}>change</button>` : html`<button class="link" @click=${() => withInitials(() => {})}>Set your initials</button> before counting`}
        </div>
        ${open ? nothing : html`<button class="primary big wide" @click=${startCount}>Count a return</button>
          <p class="hint">Starts every count at 0. Anyone with this link can count along.</p>`}
        <section class="counts" aria-label="Contents">
          ${groupItems(k.items).map((g) => html`
            ${g.label ? html`<h3 class="group">${g.label} <span class="mono">${g.items.filter((it) => counts[it.id] === it.expected).length}/${g.items.length}</span></h3>` : nothing}
            ${repeat(g.items, (it) => it.id, (it) => rowView(k, it, counts[it.id], open))}`)}
        </section>
        ${open ? html`<section class="confirm">
          <h2>Second check</h2>
          <p>Someone other than the only counter confirms the box. ${complete ? "" : "Unlocks when every count matches."}</p>
          ${S.confirmError ? html`<p class="err" role="alert">${S.confirmError}</p>` : nothing}
          <button class="primary big wide" ?disabled=${!complete || S.confirmBusy || S.pending.size > 0} @click=${confirmKit}>
            ${S.confirmBusy ? "Checking…" : `Confirm${S.me ? " as " + S.me : ""} · put on shelf`}</button>
        </section>` : nothing}
      </div>
      <aside>
        <section class="qr">
          <h2>Count on a second phone</h2>
          <div class="qr-img">${unsafeSVG(qrSvg(link))}</div>
          <p class="mono small">${link.replace(/^https?:\/\//, "")}</p>
          <button class="ghost" @click=${async () => { try { await navigator.clipboard.writeText(link); S.copied = true; update(); setTimeout(() => { S.copied = false; update(); }, 1500); } catch {} }}>${S.copied ? "Copied" : "Copy link"}</button>
        </section>
        <section class="log">
          <h2>History</h2>
          <ol>${k.events.map((e) => html`<li><span class="mono">${clock(e.at)}</span> <b>${e.actor}</b> ${eventText(e)}</li>`)}</ol>
        </section>
      </aside>
    </div>
  </main>`;
}

const open_ = (k) => k.status === "open";
function listGaps(s) {
  const fmt = (list) => list.slice(0, 4).map((m) => `${m.n} × ${m.name}`).join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");
  return [s.missing.length ? "Not back: " + fmt(s.missing) : "", s.extra.length ? "Extra: " + fmt(s.extra) : ""].filter(Boolean).join(". ");
}
function eventText(e) {
  if (e.kind === "count") return html`${e.itemName} <span class="mono">${e.from} → ${e.to}</span>`;
  if (e.kind === "close") return "confirmed it complete";
  if (e.kind === "reopen") return "started a return count";
  return "made the kit";
}

function rowView(k, it, n, open) {
  const diff = n - it.expected;
  const pend = S.pending.get(it.id);
  const conflict = S.conflicts.get(it.id);
  const state = diff === 0 ? "match" : diff < 0 ? "short" : "over";
  const word = diff === 0 ? "Match" : diff < 0 ? `${-diff} missing` : `${diff} extra`;
  if (!open) return html`<div class="row ro"><span class="row-name">${it.name}</span><span class="mono">${it.expected}</span></div>`;
  return html`<div class=${"row " + state + (conflict ? " conflict" : "")} data-item=${it.id}>
    <div class="row-text">
      <span class="row-name">${it.name}</span>
      <span class="row-state">of ${it.expected} · <b>${word}</b>${pend ? html` <i class="sending">${S.conn.online ? "sending" : "waiting for signal"}</i>` : nothing}</span>
    </div>
    <div class="stepper">
      <button aria-label=${"Remove one " + it.name} ?disabled=${n <= 0} @click=${() => bump(it, -1)}>−</button>
      <output aria-label=${it.name + " count"}>${n}</output>
      <button aria-label=${"Add one " + it.name} @click=${() => bump(it, +1)}>+</button>
    </div>
    ${conflict ? html`<p class="conflict-msg" role="alert">${conflict}</p>` : nothing}
  </div>`;
}

function qrSvg(text) {
  const q = qrcode(0, "M"); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}

function initialsSheet() {
  const a = S.askInitials;
  const submit = (e) => { e.preventDefault(); if (!saveInitials(a.value)) { a.bad = true; update(); } };
  return html`<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="ini-h">
    <form @submit=${submit}>
      <h2 id="ini-h">Your initials</h2>
      <p>Shown next to every change you make. Use the same ones on any phone.</p>
      <input id="initials-input" autocomplete="off" autocapitalize="characters" maxlength="6" placeholder="e.g. JS"
        .value=${live(a.value)} @input=${(e) => { a.value = e.target.value; a.bad = false; }} />
      ${a.bad ? html`<p class="err">1–6 letters or digits.</p>` : nothing}
      <div class="sheet-actions"><button type="button" class="ghost" @click=${() => { S.askInitials = null; update(); }}>Cancel</button><button class="primary" type="submit">Save</button></div>
    </form>
  </div>`;
}

onRoute();
setInterval(() => { if (S.route.name === "shelf" && S.shelf) update(); }, 30_000); // refresh "counting" labels
