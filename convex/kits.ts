import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { MAX_COUNT, MAX_ITEMS, canConfirm, checkUrl, cleanInitials, cleanName, cleanText, isComplete, summary, validCount, type Evidence } from "./lib/kit";

// Expected failures come back as { ok:false, code, message } so the UI can show them; only bugs throw.
const fail = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, code, message, ...extra });
const KITS_PER_DAY = 200;
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

async function byCode(ctx: QueryCtx | MutationCtx, code: string) {
  return await ctx.db.query("kits").withIndex("by_code", (q) => q.eq("code", code)).unique();
}
async function seen(ctx: MutationCtx, kitCode: string, opId: string) {
  return await ctx.db.query("events").withIndex("by_kit_op", (q) => q.eq("kitCode", kitCode).eq("opId", opId)).first();
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const kits = await ctx.db.query("kits").withIndex("by_created").order("desc").take(40);
    return kits.map((k) => {
      const s = summary(k.items, k.counts);
      return {
        code: k.code, name: k.name, example: k.example, status: k.status, items: k.items.length,
        units: k.items.reduce((a, b) => a + b.expected, 0), missing: s.missing, extra: s.extra, missingUnits: s.missingUnits,
        counted: s.counted, lastCountAt: k.lastCountAt ?? null, reviewer: k.reviewer ?? null,
        host: k.sourceUrl ? new URL(k.sourceUrl).hostname.replace(/^www\./, "") : null,
      };
    });
  },
});

export const get = query({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const k = await byCode(ctx, code);
    if (!k) return null;
    const events = await ctx.db.query("events").withIndex("by_kit", (q) => q.eq("kitCode", code)).order("desc").take(30);
    return {
      code: k.code, name: k.name, example: k.example, sourceUrl: k.sourceUrl ?? null, items: k.items, counts: k.counts,
      status: k.status, counters: k.counters, version: k.version, round: k.round, reviewer: k.reviewer ?? null,
      lastCountAt: k.lastCountAt ?? null,
      events: events.map((e) => ({ kind: e.kind, itemName: e.itemName ?? null, from: e.from ?? null, to: e.to ?? null, actor: e.actor, at: e.at, opId: e.opId })),
    };
  },
});

const itemArg = v.object({ name: v.string(), expected: v.number(), quote: v.optional(v.string()) });

export const create = mutation({
  args: { name: v.string(), sourceUrl: v.optional(v.string()), items: v.array(itemArg), actor: v.string(), opId: v.string() },
  handler: async (ctx, a) => {
    const actor = cleanInitials(a.actor);
    if (!actor) return fail("bad_actor", "Add your initials first.");
    const name = cleanName(a.name);
    if (!name) return fail("bad_name", "Give the kit a name.");
    if (a.items.length === 0) return fail("no_items", "Add at least one item.");
    if (a.items.length > MAX_ITEMS) return fail("too_many", `A kit can have up to ${MAX_ITEMS} items.`);
    const since = Date.now() - 86_400_000;
    const recent = await ctx.db.query("kits").withIndex("by_created", (q) => q.gte("createdAt", since)).take(KITS_PER_DAY + 1);
    if (recent.length > KITS_PER_DAY) return fail("limit", "Too many kits were made today. Try again tomorrow.");

    // Evidence is decided here, from the saved page result, not trusted from the browser.
    let sourceUrl: string | undefined;
    let page: { name: string; quote: string; match: Evidence }[] = [];
    if (a.sourceUrl) {
      const chk = checkUrl(a.sourceUrl);
      if (!chk.ok) return fail(chk.code, chk.message);
      sourceUrl = chk.url;
      const ex = await ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", sourceUrl!)).unique();
      page = ex?.items ?? [];
    }
    const items = [];
    const names = new Set<string>();
    for (const [i, it] of a.items.entries()) {
      const n = cleanName(it.name);
      if (!n) return fail("bad_item", `Item ${i + 1} needs a name.`);
      if (names.has(n.toLowerCase())) return fail("dup_item", `"${n}" is on the list twice.`);
      names.add(n.toLowerCase());
      if (!Number.isInteger(it.expected) || it.expected < 1 || it.expected > MAX_COUNT) return fail("bad_qty", `Quantity for "${n}" must be 1-${MAX_COUNT}.`);
      const quote = it.quote ? cleanText(it.quote).slice(0, 300) : undefined;
      const fromPage = page.find((p) => (quote && p.quote === quote) || p.name.toLowerCase() === n.toLowerCase());
      const evidence: Evidence = fromPage ? fromPage.match : "hand";
      items.push({ id: "i" + (i + 1), name: n, expected: it.expected, quote: fromPage && quote && fromPage.quote === quote ? quote : undefined, evidence });
    }
    let code = "";
    for (let tries = 0; tries < 20; tries++) {
      code = Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join("");
      if (!(await byCode(ctx, code))) break;
    }
    const now = Date.now();
    await ctx.db.insert("kits", {
      code, name, sourceUrl, example: false, items, status: "ready",
      counts: Object.fromEntries(items.map((it) => [it.id, it.expected])), counters: [], version: 1, round: 0, createdAt: now,
    });
    await ctx.db.insert("events", { kitCode: code, opId: a.opId, kind: "create", actor, version: 1, at: now });
    return { ok: true as const, code };
  },
});

/** Start counting a returned box: every count goes back to 0. */
export const startCount = mutation({
  args: { code: v.string(), actor: v.string(), opId: v.string() },
  handler: async (ctx, a) => {
    const k = await byCode(ctx, a.code);
    if (!k) return fail("no_kit", "Kit not found.");
    if (await seen(ctx, a.code, a.opId)) return { ok: true as const, duplicate: true, version: k.version };
    const actor = cleanInitials(a.actor);
    if (!actor) return fail("bad_actor", "Add your initials first.");
    if (k.status !== "ready") return fail("already_open", "This kit is already being counted.");
    const version = k.version + 1;
    await ctx.db.patch(k._id, {
      status: "open", counts: Object.fromEntries(k.items.map((it) => [it.id, 0])), counters: [], round: k.round + 1,
      reviewer: undefined, closedOpId: undefined, version, lastCountAt: Date.now(),
    });
    await ctx.db.insert("events", { kitCode: a.code, opId: a.opId, kind: "reopen", actor, version, at: Date.now() });
    return { ok: true as const, duplicate: false, version };
  },
});

/** Compare-and-set: `expectedFrom` is the number the person was looking at. If someone else changed it first, nothing is overwritten. */
export const setCount = mutation({
  args: { code: v.string(), itemId: v.string(), to: v.number(), expectedFrom: v.number(), actor: v.string(), opId: v.string() },
  handler: async (ctx, a) => {
    const k = await byCode(ctx, a.code);
    if (!k) return fail("no_kit", "Kit not found.");
    if (await seen(ctx, a.code, a.opId)) return { ok: true as const, duplicate: true, version: k.version };
    const actor = cleanInitials(a.actor);
    if (!actor) return fail("bad_actor", "Add your initials before counting.");
    if (k.status !== "open") return fail("locked", "Tap “Count a return” before changing counts.");
    const item = k.items.find((it) => it.id === a.itemId);
    if (!item) return fail("bad_item", "That item isn't on this kit's list.");
    if (!validCount(a.to)) return fail("bad_count", `Count must be a whole number from 0 to ${MAX_COUNT}.`);
    const current = k.counts[a.itemId] ?? 0;
    if (current !== a.expectedFrom) {
      const last = await ctx.db.query("events").withIndex("by_kit", (q) => q.eq("kitCode", a.code)).order("desc")
        .filter((q) => q.eq(q.field("itemId"), a.itemId)).first();
      return fail("conflict", `${last?.actor ?? "Someone"} changed ${item.name} to ${current} first. Check the box, then tap again.`, { itemId: a.itemId, current, by: last?.actor ?? null });
    }
    const version = k.version + 1, now = Date.now();
    await ctx.db.patch(k._id, {
      counts: { ...k.counts, [a.itemId]: a.to },
      counters: k.counters.includes(actor) ? k.counters : [...k.counters, actor],
      version, lastCountAt: now,
    });
    await ctx.db.insert("events", { kitCode: a.code, opId: a.opId, kind: "count", itemId: a.itemId, itemName: item.name, from: current, to: a.to, actor, version, at: now });
    return { ok: true as const, duplicate: false, version };
  },
});

/** Second check. Needs every count to match, the version the checker looked at, and a checker who isn't the only counter. */
export const confirm = mutation({
  args: { code: v.string(), reviewer: v.string(), expectedVersion: v.number(), opId: v.string() },
  handler: async (ctx, a) => {
    const k = await byCode(ctx, a.code);
    if (!k) return fail("no_kit", "Kit not found.");
    if (k.status === "ready") return k.closedOpId === a.opId ? { ok: true as const, duplicate: true, version: k.version } : fail("already_ready", "Already back on the shelf.");
    const reviewer = cleanInitials(a.reviewer);
    if (!reviewer) return fail("bad_actor", "Add your initials first.");
    if (k.version !== a.expectedVersion) return fail("stale", "The counts changed while you were checking. Look again, then confirm.", { version: k.version });
    if (!isComplete(k.items, k.counts)) {
      const s = summary(k.items, k.counts);
      return fail("mismatch", "Not complete: " + [...s.missing.map((m) => `${m.n} ${m.name} missing`), ...s.extra.map((m) => `${m.n} ${m.name} extra`)].join(", ") + ".");
    }
    if (!canConfirm(k.counters, reviewer)) return fail("same_person", `${reviewer} counted this box alone. A second person has to confirm it.`);
    const version = k.version + 1, now = Date.now();
    await ctx.db.patch(k._id, { status: "ready", reviewer, closedOpId: a.opId, version });
    await ctx.db.insert("events", { kitCode: a.code, opId: a.opId, kind: "close", actor: reviewer, version, at: now });
    return { ok: true as const, duplicate: false, version };
  },
});

/** Admin only (CLI): remove a kit and its history, e.g. kits made by the automated browser checks. */
export const remove = internalMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const k = await byCode(ctx, code);
    if (!k) return { deleted: false };
    for (const e of await ctx.db.query("events").withIndex("by_kit", (q) => q.eq("kitCode", code)).collect()) await ctx.db.delete(e._id);
    await ctx.db.delete(k._id);
    return { deleted: true };
  },
});
