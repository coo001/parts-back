import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const evidence = v.union(v.literal("exact"), v.literal("near"), v.literal("named"), v.literal("unrelated"), v.literal("none"), v.literal("hand"));

export default defineSchema({
  // A kit is a box on the shelf plus the list of what belongs in it.
  kits: defineTable({
    code: v.string(), // used in the share link: #/kit/<code>
    name: v.string(),
    sourceUrl: v.optional(v.string()),
    example: v.boolean(),
    items: v.array(v.object({ id: v.string(), name: v.string(), expected: v.number(), quote: v.optional(v.string()), evidence })),
    status: v.union(v.literal("open"), v.literal("ready")),
    counts: v.record(v.string(), v.number()),
    counters: v.array(v.string()), // initials of everyone who changed a count this round
    version: v.number(),
    round: v.number(),
    reviewer: v.optional(v.string()),
    closedOpId: v.optional(v.string()),
    lastCountAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_code", ["code"])
    .index("by_created", ["createdAt"]),

  // Append-only history. opId makes every change idempotent (a resend is applied once).
  events: defineTable({
    kitCode: v.string(),
    opId: v.string(),
    kind: v.union(v.literal("create"), v.literal("count"), v.literal("close"), v.literal("reopen")),
    itemId: v.optional(v.string()),
    itemName: v.optional(v.string()),
    from: v.optional(v.number()),
    to: v.optional(v.number()),
    actor: v.string(),
    version: v.number(),
    at: v.number(),
  })
    .index("by_kit", ["kitCode", "at"])
    .index("by_kit_op", ["kitCode", "opId"]),

  // Saved Firecrawl results. The same URL is never paid for twice.
  extractions: defineTable({
    url: v.string(),
    status: v.union(v.literal("ok"), v.literal("failed")),
    kitName: v.string(),
    pageTitle: v.optional(v.string()),
    items: v.array(v.object({ name: v.string(), quantity: v.number(), quote: v.string(), match: evidence, excerpt: v.string() })),
    error: v.optional(v.string()),
    fetchedAt: v.number(),
    // raw Firecrawl output, kept so the checks can be re-run without paying for another call
    rawJson: v.optional(v.any()),
    markdown: v.optional(v.string()),
  }).index("by_url", ["url"]),

  // One row per real Firecrawl call; the limits are counted from here.
  extractCalls: defineTable({ at: v.number(), url: v.string() }).index("by_at", ["at"]),
});
