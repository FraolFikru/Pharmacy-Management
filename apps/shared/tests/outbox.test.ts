// The offline sales queue (live.ts): a sale that can't reach the server must be
// kept, shown, taken off the stock on screen, and sent exactly once later.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TODAY, batch, catalog, panadol } from "./fixtures";

type Handler = (url: string, init: RequestInit) => unknown;
let handler: Handler;
let calls: { url: string; body: any }[];

function server(fn: Handler) {
  handler = fn;
}
const offline: Handler = () => { throw new TypeError("Failed to fetch"); };

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  calls = [];
  handler = offline;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    const out = handler(url, init); // throws = network down
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  localStorage.setItem("pm.session", JSON.stringify({ token: "t", user: { id: 2, full_name: "Dawit", role: "staff", permissions: ["pos.sell"] } }));
  localStorage.setItem("pm.catalog", JSON.stringify({ catalog: catalog([panadol([batch(1, 2, "2027-01-15"), batch(2, 5, "2027-05-01")])]), at: `${TODAY}T08:00:00Z` }));
});

const load = () => import("../src/lib/live");
const sale = { items: [{ product_id: 1, sell_mode: "unit", qty: 3 }], payment_method: "cash" };
const meta = { total: 10500, summary: "3 × Panadol 500mg", cashier: "Dawit" };
const stockOf = (live: Awaited<ReturnType<typeof load>>) => live.liveStore.get().catalog!.products[0].stock_units;

describe("offline sales queue", () => {
  it("keeps a sale that can't reach the server, with the time it was made", async () => {
    const live = await load();
    const res = await live.send("sale", sale, meta);
    expect(live.isQueued(res)).toBe(true);
    const s = live.liveStore.get();
    expect(s.online).toBe(false);
    expect(s.pending).toHaveLength(1);
    expect(s.pending[0].payload).toMatchObject({ ...sale, offline: true });
    expect(s.pending[0].payload.sold_at).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("pm.outbox")!)).toHaveLength(1); // survives closing the app
  });

  it("takes queued sales off the stock on screen", async () => {
    const live = await load();
    expect(stockOf(live)).toBe(7);
    await live.send("sale", sale, meta);
    expect(stockOf(live)).toBe(4);
  });

  it("answers at once when already offline (no waiting for a timeout)", async () => {
    const live = await load();
    await live.send("sale", sale, meta); // learns it is offline
    const n = calls.length;
    const t0 = Date.now();
    await live.send("sale", sale, meta);
    expect(Date.now() - t0).toBeLessThan(200);
    expect(calls.filter((c) => c.url.endsWith("/sales")).length).toBe(calls.slice(0, n).filter((c) => c.url.endsWith("/sales")).length);
    expect(live.liveStore.get().pending).toHaveLength(2);
  });

  it("sends the queue to /sync when the server is back, and each sale once", async () => {
    const live = await load();
    await live.send("sale", sale, meta);
    await live.send("sale", sale, meta);
    const uuids = live.liveStore.get().pending.map((o) => o.client_uuid);
    expect(new Set(uuids).size).toBe(2);

    calls = []; // count only what reaches the server once it is back
    server((url, init) => {
      if (url.endsWith("/sync")) {
        const ops = JSON.parse(String(init.body)).ops;
        return { results: ops.map((o: any) => ({ client_uuid: o.client_uuid, status: "applied" })) };
      }
      if (url.endsWith("/catalog")) return catalog([panadol([batch(1, 0, "2027-01-15"), batch(2, 1, "2027-05-01")])]);
      return {};
    });
    await live.flush();
    const s = live.liveStore.get();
    expect(s.pending).toHaveLength(0);
    expect(s.failed).toHaveLength(0);
    expect(s.online).toBe(true);
    const sent = calls.filter((c) => c.url.endsWith("/sync")).flatMap((c) => c.body.ops.map((o: any) => o.client_uuid));
    expect(sent.sort()).toEqual([...uuids].sort());
    expect(stockOf(live)).toBe(1); // the server's stock, nothing taken twice
  });

  it("a sale the server already has (sent twice) is not kept or shown as failed", async () => {
    const live = await load();
    await live.send("sale", sale, meta);
    server((url, init) => url.endsWith("/sync")
      ? { results: JSON.parse(String(init.body)).ops.map((o: any) => ({ client_uuid: o.client_uuid, status: "duplicate", original_status: "applied" })) }
      : catalog([]));
    await live.flush();
    expect(live.liveStore.get().pending).toHaveLength(0);
    expect(live.liveStore.get().failed).toHaveLength(0);
  });

  it("shows a sale the server refused, with the reason, until it is dismissed", async () => {
    const live = await load();
    await live.send("sale", sale, meta);
    server((url, init) => url.endsWith("/sync")
      ? { results: JSON.parse(String(init.body)).ops.map((o: any) => ({ client_uuid: o.client_uuid, status: "rejected", error: { message: "Product not found." } })) }
      : catalog([]));
    await live.flush();
    const s = live.liveStore.get();
    expect(s.pending).toHaveLength(0);
    expect(s.failed).toHaveLength(1);
    expect(s.failed[0].error).toBe("Product not found.");
    live.dismissFailed(s.failed[0].client_uuid);
    expect(live.liveStore.get().failed).toHaveLength(0);
  });

  it("keeps everything if the server breaks while sending", async () => {
    const live = await load();
    await live.send("sale", sale, meta);
    server(() => new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 }));
    await live.flush();
    expect(live.liveStore.get().pending).toHaveLength(1);
  });

  it("a waiting sale is still there after the app restarts", async () => {
    let live = await load();
    await live.send("sale", sale, meta);
    vi.resetModules();
    live = await load();
    expect(live.liveStore.get().pending).toHaveLength(1);
    expect(stockOf(live)).toBe(4);
  });

  it("a sale that gets no answer (internet half-down) is kept after a few seconds, not lost", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit = {}) => new Promise((_res, rej) => {
        init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
      })));
      const live = await load();
      const p = live.send("sale", sale, meta);
      await vi.advanceTimersByTimeAsync(live.SALE_TIMEOUT_MS + 10);
      const res = await p;
      expect(live.isQueued(res)).toBe(true);
      expect(live.SALE_TIMEOUT_MS).toBeLessThanOrEqual(8_000);
      expect(live.liveStore.get().pending).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("online, a sale goes straight to the server with its own client_uuid", async () => {
    server((url) => (url.endsWith("/sales") ? { id: 9, receipt_no: "R000009" } : catalog([])));
    const live = await load();
    const res = await live.send("sale", sale, meta);
    expect(live.isQueued(res)).toBe(false);
    const post = calls.find((c) => c.url.endsWith("/sales"))!;
    expect(post.body.client_uuid).toMatch(/[0-9a-f-]{36}/);
    expect(live.liveStore.get().pending).toHaveLength(0);
  });

  it("a refused sale online is shown as an error, not queued", async () => {
    server((url) => (url.endsWith("/sales")
      ? new Response(JSON.stringify({ error: { code: "empty", message: "The cart is empty." } }), { status: 400 }) : catalog([])));
    const live = await load();
    await expect(live.send("sale", sale, meta)).rejects.toThrow("The cart is empty.");
    expect(live.liveStore.get().pending).toHaveLength(0);
  });
});

describe("offline queue when the computer's storage is full", () => {
  it("drops the saved product list to make room for a sale", async () => {
    const live = await load();
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === "pm.outbox" && this.getItem("pm.catalog") !== null) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      const res = await live.send("sale", sale, meta);
      expect(live.isQueued(res)).toBe(true);
      expect(JSON.parse(localStorage.getItem("pm.outbox")!)).toHaveLength(1);
      expect(localStorage.getItem("pm.catalog")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("says the sale was not saved when there is no room at all", async () => {
    const live = await load();
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === "pm.outbox") throw new DOMException("full", "QuotaExceededError");
      return real.call(this, k, v);
    });
    try {
      await expect(live.send("sale", sale, meta)).rejects.toThrow("storage is full");
    } finally {
      spy.mockRestore();
    }
  });
});
