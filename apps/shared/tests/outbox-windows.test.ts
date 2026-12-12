// The desktop app runs Counter, Inventory and Owner as separate pages that share
// one outbox on this computer (and the web app can be open in two tabs). A page
// must never lose a sale another page added.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TODAY, batch, catalog, panadol } from "./fixtures";

type Handler = (url: string, init: RequestInit) => unknown;
let handler: Handler;
const offline: Handler = () => { throw new TypeError("Failed to fetch"); };
const sale = { items: [{ product_id: 1, sell_mode: "unit", qty: 1 }], payment_method: "cash" };
const meta = { total: 3500, summary: "1 × Panadol 500mg", cashier: "Dawit" };
const stored = () => JSON.parse(localStorage.getItem("pm.outbox") ?? "[]") as { client_uuid: string }[];

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  handler = offline;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const out = handler(url, init);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  localStorage.setItem("pm.session", JSON.stringify({ token: "t", user: { id: 2, full_name: "Dawit", role: "staff", permissions: ["pos.sell"] } }));
  localStorage.setItem("pm.catalog", JSON.stringify({ catalog: catalog([panadol([batch(1, 50, "2027-01-15")])]), at: `${TODAY}T08:00:00Z` }));
});

/** A second page: the same code loaded again, sharing localStorage. */
async function page() {
  vi.resetModules();
  return import("../src/lib/live");
}
const applyAll: Handler = (url, init) => url.endsWith("/sync")
  ? { results: JSON.parse(String(init.body)).ops.map((o: { client_uuid: string }) => ({ client_uuid: o.client_uuid, status: "applied" })) }
  : catalog([panadol([batch(1, 50, "2027-01-15")])]);

describe("outbox shared by several pages", () => {
  it("a page sending its older list does not wipe a sale another page added", async () => {
    const counter = await page();
    await counter.send("sale", sale, meta);                 // X1, offline
    const inventory = await page();                          // opened while X1 waits: it knows X1
    expect(inventory.liveStore.get().pending).toHaveLength(1);
    await counter.send("sale", sale, meta);                 // X2: the Inventory page doesn't know it yet
    const x2 = stored()[1].client_uuid;

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockClear(); // count only what is sent once the internet is back
    handler = applyAll;
    await inventory.flush();                                 // Inventory sends first
    // X2 must still be waiting (or already sent), never silently dropped
    const sent = new Set<string>();
    (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter(([u]) => String(u).endsWith("/sync"))
      .forEach(([, init]) => JSON.parse(String((init as RequestInit).body)).ops.forEach((o: { client_uuid: string }) => sent.add(o.client_uuid)));
    expect(sent.has(x2) || stored().some((o) => o.client_uuid === x2)).toBe(true);
  });

  it("every page sees the same waiting sales", async () => {
    const counter = await page();
    const inventory = await page();
    await counter.send("sale", sale, meta);
    window.dispatchEvent(new StorageEvent("storage", { key: "pm.outbox" })); // what the browser does in the other page
    expect(inventory.liveStore.get().pending).toHaveLength(1);
    expect(inventory.liveStore.get().catalog!.products[0].stock_units).toBe(49);
  });

  it("two pages sending at the same time send each sale once", async () => {
    const counter = await page();
    await counter.send("sale", sale, meta);
    await counter.send("sale", sale, meta);
    const inventory = await page();
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockClear();
    handler = applyAll;
    await Promise.all([counter.flush(), inventory.flush()]);
    const sent: string[] = [];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter(([u]) => String(u).endsWith("/sync"))
      .forEach(([, init]) => JSON.parse(String((init as RequestInit).body)).ops.forEach((o: { client_uuid: string }) => sent.push(o.client_uuid)));
    expect(sent.length).toBe(2);
    expect(new Set(sent).size).toBe(2);
    expect(stored()).toHaveLength(0);
  });
});
