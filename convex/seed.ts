import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { SAVED_PAGES } from "./seedData";

// Two example kits so a first visitor never sees an empty shelf, plus the saved page results
// (so pasting these URLs again costs no Firecrawl credits).
// Run once: npx convex run seed:examples
export const examples = internalMutation({
  args: { reset: v.optional(v.boolean()) },
  handler: async (ctx, { reset }) => {
    const now = Date.now();
    for (const p of SAVED_PAGES) {
      for (const url of p.urls) {
        const old = await ctx.db.query("extractions").withIndex("by_url", (q) => q.eq("url", url)).unique();
        const doc = { url, status: "ok" as const, kitName: p.kitName, pageTitle: p.pageTitle, items: p.items.map((i) => ({ ...i })), fetchedAt: Date.parse("2026-12-30T07:55:00Z") };
        if (old) await ctx.db.replace(old._id, doc);
        else await ctx.db.insert("extractions", doc);
      }
    }
    const [dewalt, , mako] = SAVED_PAGES;
    const fromPage = (p: (typeof SAVED_PAGES)[number]) => p.items.map((i) => ({ name: i.name, expected: i.quantity, quote: i.quote, evidence: i.match }));

    const kits = [
      {
        code: "dcd771", name: "DeWalt DCD771C2 drill kit", sourceUrl: dewalt.urls[0],
        items: [{ name: "20V MAX* Compact Drill/Driver", expected: 1, evidence: "hand" as const }, ...fromPage(dewalt)],
        // Mid-return: one battery hasn't come back.
        counts: [1, 1, 1, 1], status: "open" as const, counters: ["JS"], createdAt: now - 3 * 86_400_000, lastCountAt: now - 40 * 60_000,
      },
      {
        code: "mako64", name: "iFixit Mako driver kit", sourceUrl: mako.urls[0],
        items: [
          { name: "4 mm aluminum driver handle", expected: 1, evidence: "hand" as const },
          { name: "Flexible extension", expected: 1, evidence: "hand" as const },
          ...fromPage(mako),
        ],
        counts: null, status: "ready" as const, counters: ["JS"], reviewer: "LK", createdAt: now - 4 * 86_400_000, lastCountAt: now - 26 * 3_600_000,
      },
    ];
    for (const k of kits) {
      const old = await ctx.db.query("kits").withIndex("by_code", (q) => q.eq("code", k.code)).unique();
      if (old && !reset) continue;
      if (old) {
        await ctx.db.delete(old._id);
        for (const e of await ctx.db.query("events").withIndex("by_kit", (q) => q.eq("kitCode", k.code)).collect()) await ctx.db.delete(e._id);
      }
      const items = k.items.map((it, i) => ({ ...it, id: "i" + (i + 1) }));
      const counts = Object.fromEntries(items.map((it, i) => [it.id, k.counts ? k.counts[i] : it.expected]));
      await ctx.db.insert("kits", {
        code: k.code, name: k.name, sourceUrl: k.sourceUrl, example: true, items, status: k.status, counts, counters: k.counters,
        version: 3, round: 1, reviewer: k.reviewer, lastCountAt: k.lastCountAt, createdAt: k.createdAt,
      });
      await ctx.db.insert("events", { kitCode: k.code, opId: "seed-create", kind: "create", actor: "JS", version: 1, at: k.createdAt });
      await ctx.db.insert("events", { kitCode: k.code, opId: "seed-open", kind: "reopen", actor: "JS", version: 2, at: k.lastCountAt - 60_000 });
      if (k.status === "ready") await ctx.db.insert("events", { kitCode: k.code, opId: "seed-close", kind: "close", actor: "LK", version: 3, at: k.lastCountAt });
      else await ctx.db.insert("events", { kitCode: k.code, opId: "seed-count", kind: "count", itemId: "i2", itemName: items[1].name, from: 0, to: 1, actor: "JS", version: 3, at: k.lastCountAt });
    }
    return { ok: true };
  },
});
