import { action, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { evidence } from "./schema";
import { checkUrl, limitDecision, normalizeExtraction, startOfUtcDay, type Candidate } from "./lib/kit";

declare const process: { env: Record<string, string | undefined> };
const FIRECRAWL = "https://api.firecrawl.dev/v2/scrape";
const FAILED_RETRY_MS = 10 * 60_000;

const PROMPT =
  "List the physical items this product page says come in the box or kit. Only include items the page explicitly lists as included. " +
  "For each item give a short name, the quantity as an integer (1 if not stated), and a short verbatim quote copied from the page that shows it is included. " +
  "Do not add the tool itself unless the page lists it as an included item. Do not guess.";
const SCHEMA = {
  type: "object",
  properties: {
    kitName: { type: "string" },
    included: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, quantity: { type: "integer" }, quote: { type: "string" } },
        required: ["name", "quantity", "quote"],
      },
    },
  },
  required: ["kitName", "included"],
};

type Result =
  | { ok: true; url: string; kitName: string; pageTitle: string | null; items: Candidate[]; cached: boolean; fetchedAt: number }
  | { ok: false; code: string; message: string; manual: boolean };

export const cached = internalQuery({
  args: { url: v.string() },
  handler: async (ctx, { url }) => ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", url)).unique(),
});

/** Atomically counts today's calls and reserves one. Mutations are serialised, so two racing visitors can't both slip past the limit. */
export const reserve = internalMutation({
  args: { url: v.string() },
  handler: async (ctx, { url }) => {
    const now = Date.now();
    const today = await ctx.db.query("extractCalls").withIndex("by_at", (q) => q.gte("at", startOfUtcDay(now))).take(200);
    const d = limitDecision(today.map((c) => c.at), now);
    if (!d.ok) return d;
    await ctx.db.insert("extractCalls", { at: now, url });
    return d;
  },
});

/** Drop a saved result so the next visitor's request reads the page again. */
export const forget = internalMutation({
  args: { url: v.string() },
  handler: async (ctx, { url }) => {
    const doc = await ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", url)).unique();
    if (doc) await ctx.db.delete(doc._id);
    return { deleted: Boolean(doc) };
  },
});

/** Re-run the quote checks on a stored page (after improving the rules) without another Firecrawl call. */
export const recheck = internalMutation({
  args: { url: v.string() },
  handler: async (ctx, { url }) => {
    const doc = await ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", url)).unique();
    if (!doc || doc.markdown === undefined) return { ok: false };
    const { kitName, items } = normalizeExtraction(doc.rawJson, doc.markdown);
    await ctx.db.patch(doc._id, { items, kitName: kitName || doc.kitName });
    return { ok: true, items: items.length };
  },
});

export const save = internalMutation({
  args: {
    url: v.string(), status: v.union(v.literal("ok"), v.literal("failed")), kitName: v.string(), pageTitle: v.optional(v.string()),
    items: v.array(v.object({ name: v.string(), quantity: v.number(), quote: v.string(), match: evidence, excerpt: v.string() })),
    error: v.optional(v.string()), rawJson: v.optional(v.any()), markdown: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const old = await ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", a.url)).unique();
    const doc = { ...a, fetchedAt: Date.now() };
    if (old) await ctx.db.replace(old._id, doc);
    else await ctx.db.insert("extractions", doc);
    return doc.fetchedAt;
  },
});

/** Shown in the footer so visitors know how much page reading is left today. */
export const budget = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const today = await ctx.db.query("extractCalls").withIndex("by_at", (q) => q.gte("at", startOfUtcDay(now))).take(200);
    return { usedToday: today.length };
  },
});

export const fromUrl = action({
  args: { url: v.string() },
  handler: async (ctx, { url: raw }): Promise<Result> => {
    const chk = checkUrl(raw);
    if (!chk.ok) return { ok: false, code: chk.code, message: chk.message, manual: false };
    const url = chk.url;

    const hit = await ctx.runQuery(internal.extract.cached, { url });
    if (hit?.status === "ok")
      return { ok: true, url, kitName: hit.kitName, pageTitle: hit.pageTitle ?? null, items: hit.items as Candidate[], cached: true, fetchedAt: hit.fetchedAt };
    if (hit?.status === "failed" && Date.now() - hit.fetchedAt < FAILED_RETRY_MS)
      return { ok: false, code: "failed_recently", message: hit.error ?? "This page couldn't be read a few minutes ago.", manual: true };

    const key = process.env.FIRECRAWL_API_KEY;
    if (!key) return { ok: false, code: "not_configured", message: "Page reading isn't set up on this server. Type the list yourself.", manual: true };

    const slot = await ctx.runMutation(internal.extract.reserve, { url });
    if (!slot.ok) return { ok: false, code: slot.code, message: slot.message, manual: true };

    let body: any;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 60_000);
      const res = await fetch(FIRECRAWL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url, formats: [{ type: "json", prompt: PROMPT, schema: SCHEMA }, "markdown"], timeout: 50_000 }),
        signal: ctl.signal,
      });
      clearTimeout(timer);
      body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) throw new Error(`Firecrawl ${res.status}`);
    } catch (e: any) {
      const message = "This page couldn't be read (" + String(e?.message ?? e).slice(0, 60) + "). Type the list yourself.";
      await ctx.runMutation(internal.extract.save, { url, status: "failed", kitName: "", items: [], error: message });
      return { ok: false, code: "fetch_failed", message, manual: true };
    }

    const data = body.data ?? {};
    const { kitName, items } = normalizeExtraction(data.json, String(data.markdown ?? ""));
    const pageTitle = String(data.metadata?.title ?? "").slice(0, 160) || undefined;
    const fetchedAt = await ctx.runMutation(internal.extract.save, {
      url, status: "ok", kitName: kitName || pageTitle || "", pageTitle, items, rawJson: data.json ?? null, markdown: String(data.markdown ?? "").slice(0, 300_000),
    });
    return { ok: true, url, kitName: kitName || pageTitle || "", pageTitle: pageTitle ?? null, items, cached: false, fetchedAt };
  },
});
