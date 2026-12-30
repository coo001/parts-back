import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";
// @ts-ignore vite glob
const modules = import.meta.glob("../../convex/**/*.ts");
// @ts-ignore json fixture
import dewalt from "../fixtures/dewalt.json";

const DEWALT = "https://www.dewalt.com/product/dcd771c2/20v-max-12-cordless-drill-driver-kit-compact";
let n = 0;
const op = () => "op" + ++n;
const T = () => convexTest(schema, modules);

async function makeKit(t: any, items = [{ name: "Battery", expected: 2 }, { name: "Charger", expected: 1 }]) {
  const r = await t.mutation(api.kits.create, { name: "Drill kit 3", items, actor: "JS", opId: op() });
  expect(r.ok).toBe(true);
  return r.code as string;
}
const get = (t: any, code: string) => t.query(api.kits.get, { code });
const count = (t: any, code: string, itemId: string, to: number, expectedFrom: number, actor = "JS", opId = op()) =>
  t.mutation(api.kits.setCount, { code, itemId, to, expectedFrom, actor, opId });

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("making a kit", () => {
  test("validates on the server", async () => {
    const t = T();
    const bad = (args: any) => t.mutation(api.kits.create, { name: "K", items: [{ name: "A", expected: 1 }], actor: "JS", opId: op(), ...args });
    expect((await bad({ actor: "" })).code).toBe("bad_actor");
    expect((await bad({ name: "  " })).code).toBe("bad_name");
    expect((await bad({ items: [] })).code).toBe("no_items");
    expect((await bad({ items: [{ name: "A", expected: 0 }] })).code).toBe("bad_qty");
    expect((await bad({ items: [{ name: "A", expected: 1.5 }] })).code).toBe("bad_qty");
    expect((await bad({ items: [{ name: "A", expected: 1 }, { name: "a", expected: 1 }] })).code).toBe("dup_item");
    expect((await bad({ items: Array.from({ length: 81 }, (_, i) => ({ name: "B" + i, expected: 1 })) })).code).toBe("too_many");
    expect((await bad({ sourceUrl: "http://192.168.1.1/" })).code).toBe("private");
  });

  test("evidence comes from the saved page result, not from the browser", async () => {
    const t = T();
    await t.mutation(internal.extract.save, {
      url: DEWALT, status: "ok", kitName: "Kit", items: [
        { name: "Charger", quantity: 1, quote: "a charger", match: "exact", excerpt: "…" },
        { name: "Case", quantity: 1, quote: "a hard case", match: "none", excerpt: "" },
      ],
    });
    const r = await t.mutation(api.kits.create, {
      name: "DeWalt", sourceUrl: DEWALT + "?utm_source=x", actor: "js", opId: op(),
      items: [{ name: "Charger", expected: 1, quote: "a charger" }, { name: "Drill", expected: 1, quote: "made up quote" }, { name: "Case", expected: 1, quote: "a hard case" }],
    });
    const k = await get(t, r.code);
    expect(k.items.map((i: any) => i.evidence)).toEqual(["exact", "hand", "none"]);
    expect(k.items[1].quote).toBeUndefined();
    expect(k.sourceUrl).toBe(DEWALT);
    expect(k.status).toBe("ready");
    expect(k.events[0].actor).toBe("JS");
  });
});

describe("counting a return", () => {
  test("start resets counts; counting needs an open round", async () => {
    const t = T();
    const code = await makeKit(t);
    expect((await count(t, code, "i1", 1, 2)).code).toBe("locked");
    expect((await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() })).ok).toBe(true);
    const k = await get(t, code);
    expect(k.counts).toEqual({ i1: 0, i2: 0 });
    expect(k.status).toBe("open");
    expect((await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() })).code).toBe("already_open");
  });

  test("bad input is refused", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    expect((await count(t, code, "i9", 1, 0)).code).toBe("bad_item");
    expect((await count(t, code, "i1", -1, 0)).code).toBe("bad_count");
    expect((await count(t, code, "i1", 100, 0)).code).toBe("bad_count");
    expect((await count(t, code, "i1", 1, 0, "  ")).code).toBe("bad_actor");
    expect((await count(t, "nope", "i1", 1, 0)).code).toBe("no_kit");
  });

  test("same item changed on two phones at once: one wins, the other gets a conflict and nothing is overwritten", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    const [a, b] = await Promise.all([count(t, code, "i1", 1, 0, "JS"), count(t, code, "i1", 2, 0, "LK")]);
    const results = [a, b];
    expect(results.filter((r: any) => r.ok)).toHaveLength(1);
    const lost = results.find((r: any) => !r.ok);
    expect(lost.code).toBe("conflict");
    expect(lost.message).toMatch(/changed Battery to/);
    const k = await get(t, code);
    expect([1, 2]).toContain(k.counts.i1);
    expect(k.events.filter((e: any) => e.kind === "count")).toHaveLength(1);
  });

  test("different items on two phones both apply", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    await Promise.all([count(t, code, "i1", 1, 0, "JS"), count(t, code, "i2", 1, 0, "LK")]);
    expect((await get(t, code)).counts).toEqual({ i1: 1, i2: 1 });
  });

  test("a resent change (same opId after a dropped connection) is applied once", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    const id = op();
    expect((await count(t, code, "i1", 1, 0, "JS", id)).duplicate).toBe(false);
    expect((await count(t, code, "i1", 1, 0, "JS", id)).duplicate).toBe(true);
    const k = await get(t, code);
    expect(k.counts.i1).toBe(1);
    expect(k.events.filter((e: any) => e.kind === "count")).toHaveLength(1);
  });
});

describe("second check", () => {
  async function counted(t: any, actor = "JS") {
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor, opId: op() });
    await count(t, code, "i1", 2, 0, actor);
    await count(t, code, "i2", 1, 0, actor);
    return code;
  }
  const confirm = async (t: any, code: string, reviewer: string, version?: number) =>
    t.mutation(api.kits.confirm, { code, reviewer, expectedVersion: version ?? (await get(t, code)).version, opId: op() });

  test("missing or extra parts block it, by name", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    await count(t, code, "i1", 1, 0);
    await count(t, code, "i2", 2, 0);
    const r = await confirm(t, code, "LK");
    expect(r.code).toBe("mismatch");
    expect(r.message).toBe("Not complete: 1 Battery missing, 1 Charger extra.");
  });

  test("the only counter can't confirm their own count", async () => {
    const t = T();
    const code = await counted(t, "JS");
    expect((await confirm(t, code, "js")).code).toBe("same_person");
    const ok = await confirm(t, code, "LK");
    expect(ok.ok).toBe(true);
    const k = await get(t, code);
    expect(k.status).toBe("ready");
    expect(k.reviewer).toBe("LK");
  });

  test("if counts change while checking, confirm is refused", async () => {
    const t = T();
    const code = await counted(t, "JS");
    const seenVersion = (await get(t, code)).version;
    await count(t, code, "i2", 0, 1, "JS");
    await count(t, code, "i2", 1, 0, "JS");
    expect((await confirm(t, code, "LK", seenVersion)).code).toBe("stale");
  });

  test("two counters: either may confirm", async () => {
    const t = T();
    const code = await makeKit(t);
    await t.mutation(api.kits.startCount, { code, actor: "JS", opId: op() });
    await count(t, code, "i1", 2, 0, "JS");
    await count(t, code, "i2", 1, 0, "LK");
    expect((await confirm(t, code, "JS")).ok).toBe(true);
  });
});

describe("shelf + seed", () => {
  test("seed adds two example kits and saved page results, and is idempotent", async () => {
    const t = T();
    await t.mutation(internal.seed.examples, {});
    await t.mutation(internal.seed.examples, {});
    const list = await t.query(api.kits.list, {});
    expect(list.map((k: any) => k.code).sort()).toEqual(["dcd771", "mako64"]);
    expect(list.every((k: any) => k.example)).toBe(true);
    const dw = list.find((k: any) => k.code === "dcd771");
    expect(dw.missing).toEqual([{ name: "20V MAX* batteries", n: 1 }]);
    expect(list.find((k: any) => k.code === "mako64").status).toBe("ready");
  });
});

describe("Firecrawl action", () => {
  const ok = () => new Response(JSON.stringify({ success: true, data: (dewalt as any).data }), { status: 200, headers: { "content-type": "application/json" } });

  test("private addresses never reach Firecrawl", async () => {
    const t = T();
    const f = vi.fn(ok); vi.stubGlobal("fetch", f);
    const r = await t.action(api.extract.fromUrl, { url: "http://169.254.169.254/latest" });
    expect(r).toMatchObject({ ok: false, code: "private" });
    expect(f).not.toHaveBeenCalled();
  });

  test("reads a page once, then reuses the saved result", async () => {
    const t = T();
    process.env.FIRECRAWL_API_KEY = "test-key";
    const f = vi.fn(ok); vi.stubGlobal("fetch", f);
    const a = await t.action(api.extract.fromUrl, { url: DEWALT });
    expect(a.ok && a.cached).toBe(false);
    expect(a.ok && a.items.map((i: any) => i.match)).toEqual(["exact", "exact", "exact"]);
    const [, init] = f.mock.calls[0] as any;
    const body = JSON.parse(init.body);
    expect(body.formats[0].type).toBe("json");
    expect(body.formats[1]).toBe("markdown");
    const b = await t.action(api.extract.fromUrl, { url: DEWALT + "#reviews" });
    expect(b.ok && b.cached).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });

  test("limits stop real calls and offer typing the list instead", async () => {
    const t = T();
    process.env.FIRECRAWL_API_KEY = "test-key";
    const f = vi.fn(ok); vi.stubGlobal("fetch", f);
    for (let i = 0; i < 3; i++) expect((await t.action(api.extract.fromUrl, { url: `https://example.com/p${i}` })).ok).toBe(true);
    const r = await t.action(api.extract.fromUrl, { url: "https://example.com/p9" });
    expect(r).toMatchObject({ ok: false, code: "limit_minute", manual: true });
    expect(f).toHaveBeenCalledTimes(3);
    // the day cap
    await t.run(async (ctx: any) => { for (let i = 0; i < 40; i++) await ctx.db.insert("extractCalls", { at: Date.now() - 120_000 - i, url: "x" }); });
    const d = await t.action(api.extract.fromUrl, { url: "https://example.com/q" });
    expect(d).toMatchObject({ code: "limit_day", manual: true });
  });

  test("a failed read is saved so it isn't retried (and paid for) right away", async () => {
    const t = T();
    process.env.FIRECRAWL_API_KEY = "test-key";
    const f = vi.fn(async () => new Response("{}", { status: 500 })); vi.stubGlobal("fetch", f);
    expect((await t.action(api.extract.fromUrl, { url: "https://example.com/broken" })).code).toBe("fetch_failed");
    expect((await t.action(api.extract.fromUrl, { url: "https://example.com/broken" })).code).toBe("failed_recently");
    expect(f).toHaveBeenCalledTimes(1);
  });

  test("without a key it says so and offers typing the list", async () => {
    const t = T();
    delete process.env.FIRECRAWL_API_KEY;
    const r = await t.action(api.extract.fromUrl, { url: "https://example.com/z" });
    expect(r).toMatchObject({ code: "not_configured", manual: true });
  });
});
