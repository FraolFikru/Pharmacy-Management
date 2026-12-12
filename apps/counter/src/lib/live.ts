// GENERATED from apps/shared/src/lib/live.ts. Edit it there, then run: node apps/shared/sync.mjs
// Live data, the SEER way, with an offline queue for counter sales.
//
// - Every change goes straight to the server and waits for its answer, so a
//   refused change shows its reason right away.
// - A SALE that cannot reach the server (no internet, server asleep) is kept on
//   this computer instead of being lost: it waits in the outbox with the time it
//   was made, the stock on screen goes down straight away, and the outbox is sent
//   to /sync as soon as the server answers again. Each sale carries a
//   client_uuid, so sending it twice still records it once.
// - The outbox lives in localStorage and that copy is the only one that counts:
//   the desktop app runs Counter, Inventory and Owner as separate pages (and the
//   web app may be open in two tabs), so every change re-reads it, changes it and
//   writes it back, pages follow each other's changes ("storage" event), and only
//   one page sends at a time (a short lock on this computer).
// - The product list reloads every 30 s while the screen is open, straight away
//   when the tab comes back or the network returns, and 10 s after a failed load.
//   It is kept on this computer too, so the app opens with it offline.
import { api, ApiError, NetworkError } from "./api";
import { sellableBatches } from "./pricing";
import type { Catalog } from "./types";

/** A sale made while offline, waiting to be sent. */
export interface QueuedOp {
  client_uuid: string;
  type: "sale";
  payload: Record<string, unknown>;
  queued_at: string;
  total: number; // santim, as priced on this computer
  summary: string; // "2 × Panadol 500mg, 1 × Nivea …"
  cashier: string;
}
/** A queued sale the server refused (the reason is shown at the counter). */
export interface FailedOp extends QueuedOp {
  error: string;
  failed_at: string;
}

export interface LiveState {
  online: boolean; // the last call to the server got through
  lastSync: string | null; // when the data was last reloaded
  catalog: Catalog | null;
  pending: QueuedOp[]; // sales waiting to be sent
  failed: FailedOp[]; // sales the server refused
  sending: boolean; // the outbox is being sent right now
}

const CATALOG_KEY = "pm.catalog";
const OUTBOX_KEY = "pm.outbox";
const FAILED_KEY = "pm.outbox.failed";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage full or blocked
  }
}

/**
 * Save the outbox. A sale must never be kept only in memory: if storage is full,
 * the saved product list makes room (it can be downloaded again, a sale can't);
 * if it still doesn't fit, say so, so the counter doesn't show "saved".
 */
function writeOrMakeRoom(key: string, value: unknown) {
  if (write(key, value)) return;
  try { localStorage.removeItem(CATALOG_KEY); } catch { /* ignore */ }
  if (!write(key, value)) throw new Error("This computer's storage is full, so the sale could not be kept offline. It was not saved.");
}

const saved = read<{ catalog: Catalog; at: string } | null>(CATALOG_KEY, null);
const savedPending = read<QueuedOp[]>(OUTBOX_KEY, []);

let serverCatalog: Catalog | null = saved?.catalog ?? null; // as the server last sent it
let state: LiveState = {
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  lastSync: saved?.at ?? null,
  catalog: withPending(serverCatalog, savedPending),
  pending: savedPending,
  failed: read<FailedOp[]>(FAILED_KEY, []),
  sending: false,
};
const listeners = new Set<() => void>();

function set(patch: Partial<LiveState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const liveStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => state,
};

/** The server's product list minus the stock of sales still waiting in the outbox (FEFO, like the server). */
function withPending(cat: Catalog | null, pending: QueuedOp[]): Catalog | null {
  if (!cat || !pending.length) return cat;
  const products = cat.products.map((p) => ({ ...p, batches: p.batches.map((b) => ({ ...b })) }));
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const op of pending) {
    const day = String(op.payload.sold_at ?? op.queued_at).slice(0, 10);
    for (const item of (op.payload.items as { product_id: number; sell_mode: string; qty: number }[]) ?? []) {
      const p = byId.get(item.product_id);
      if (!p) continue;
      let need = item.sell_mode === "pack" ? item.qty * p.units_per_pack : item.qty;
      for (const b of sellableBatches(p, cat.today > day ? cat.today : day)) {
        if (need <= 0) break;
        const take = Math.min(need, b.qty_remaining);
        b.qty_remaining -= take;
        need -= take;
      }
      p.stock_units = p.batches.reduce((s, b) => s + b.qty_remaining, 0);
    }
  }
  return { ...cat, products };
}

/** The outbox as stored on this computer (another page may have changed it). */
const storedPending = () => read<QueuedOp[]>(OUTBOX_KEY, []);
const storedFailed = () => read<FailedOp[]>(FAILED_KEY, []);

/** Change the stored outbox (read, change, write back), then show it. */
function updatePending(change: (ops: QueuedOp[]) => QueuedOp[]) {
  const next = change(storedPending());
  writeOrMakeRoom(OUTBOX_KEY, next);
  set({ pending: next, catalog: withPending(serverCatalog, next) });
}
function updateFailed(change: (ops: FailedOp[]) => FailedOp[]) {
  const next = change(storedFailed());
  writeOrMakeRoom(FAILED_KEY, next);
  set({ failed: next });
}

// Another page (another app in the desktop app, another tab) changed the outbox: show it here too.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === OUTBOX_KEY) {
      const pending = storedPending();
      set({ pending, catalog: withPending(serverCatalog, pending) });
    }
    if (e.key === null || e.key === FAILED_KEY) set({ failed: storedFailed() });
  });
}

// Only one page sends the outbox at a time. The lock is renewed while sending and
// runs out by itself if that page is closed halfway. (Not a perfect lock, but the
// server records each sale once anyway, thanks to its client_uuid.)
const LOCK_KEY = "pm.outbox.lock";
const LOCK_MS = 60_000;
const pageId = Math.random().toString(36).slice(2);
function takeLock(): boolean {
  const cur = read<{ id: string; at: number } | null>(LOCK_KEY, null);
  if (cur && cur.id !== pageId && Date.now() - cur.at < LOCK_MS) return false;
  if (!write(LOCK_KEY, { id: pageId, at: Date.now() })) return true; // can't store a lock: send anyway (sending twice is harmless)
  return read<{ id: string } | null>(LOCK_KEY, null)?.id === pageId;
}
function releaseLock() {
  if (read<{ id: string } | null>(LOCK_KEY, null)?.id === pageId) {
    try { localStorage.removeItem(LOCK_KEY); } catch { /* ignore */ }
  }
}

/** Fetch the product list (with stock) from the server. */
export async function loadCatalog(): Promise<Catalog | null> {
  try {
    const cat = await api<Catalog>("/catalog", { timeoutMs: 30_000 });
    const at = new Date().toISOString();
    serverCatalog = cat;
    const pending = storedPending();
    set({ catalog: withPending(cat, pending), pending, online: true, lastSync: at });
    write(CATALOG_KEY, { catalog: cat, at });
    if (pending.length) void flush();
    return state.catalog;
  } catch (e) {
    if (e instanceof NetworkError) {
      set({ online: false });
      return state.catalog;
    }
    throw e;
  }
}

export const uuid = () =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16),
      );

export type Change = "sale" | "stock_in" | "push" | "product_update";

/**
 * How long the counter waits for the server before keeping a sale on this
 * computer instead. Short on purpose: with "Wi-Fi connected but no internet"
 * the request neither fails nor answers. If it did reach the server after all,
 * sending it again later records it once (client_uuid).
 */
export const SALE_TIMEOUT_MS = 6_000;

/** What a sale returns when it was kept on this computer instead of reaching the server. */
export interface Queued { queued: true; client_uuid: string }
export const isQueued = (r: unknown): r is Queued => !!r && typeof r === "object" && (r as Queued).queued === true;

/**
 * Send one change to the server and wait for its answer. Throws (with the
 * server's reason) if it is refused. A sale that cannot reach the server is
 * queued on this computer and returns { queued: true }; any other change
 * throws when offline and nothing is saved.
 */
export async function send(type: Change, payload: Record<string, unknown>,
  meta?: { total: number; summary: string; cashier: string }): Promise<unknown> {
  const opts = { timeoutMs: type === "sale" ? SALE_TIMEOUT_MS : 30_000 };
  const body = type === "sale" || type === "stock_in"
    ? { ...payload, client_uuid: (payload.client_uuid as string | undefined) ?? uuid() } : payload;

  // Offline already, or older sales still waiting: queue this one behind them.
  if (type === "sale" && (!state.online || storedPending().length)) return queue(body, meta);

  let res: unknown;
  try {
    res = await post(type, body, opts);
  } catch (e) {
    if (e instanceof NetworkError) {
      set({ online: false });
      if (type === "sale") return queue(body, meta); // it may have reached the server; the client_uuid makes a resend harmless
    }
    throw e;
  }
  set({ online: true });
  void loadCatalog().catch(() => undefined);
  return res;
}

function queue(body: Record<string, unknown>, meta?: { total: number; summary: string; cashier: string }): Queued {
  const now = new Date().toISOString();
  const op: QueuedOp = {
    client_uuid: body.client_uuid as string,
    type: "sale",
    payload: { ...body, sold_at: now, offline: true },
    queued_at: now,
    total: meta?.total ?? 0,
    summary: meta?.summary ?? "",
    cashier: meta?.cashier ?? "",
  };
  updatePending((ops) => (ops.some((o) => o.client_uuid === op.client_uuid) ? ops : [...ops, op]));
  void flush(); // the server may be back already
  return { queued: true, client_uuid: op.client_uuid };
}

let flushing: Promise<void> | null = null;
let again = false;

/**
 * Send the outbox to the server, oldest first. Safe to call any time: a call
 * made while a send is under way runs once more after it (the connection may
 * have come back in between).
 */
export function flush(): Promise<void> {
  if (flushing) {
    again = true;
    return flushing;
  }
  if (!storedPending().length) return Promise.resolve();
  if (!takeLock()) return Promise.resolve(); // another page is sending; it will finish the job
  flushing = (async () => {
    set({ sending: true });
    let sent = 0;
    try {
      for (;;) {
        const batch = storedPending().slice(0, 50); // always the stored list: another page may have added sales
        if (!batch.length) break;
        write(LOCK_KEY, { id: pageId, at: Date.now() }); // still sending
        const r = await api<{ results: { client_uuid: string; status: string; original_status?: string; error?: { message?: string } }[] }>(
          "/sync", { body: { ops: batch.map((o) => ({ client_uuid: o.client_uuid, type: o.type, payload: o.payload })) }, timeoutMs: 60_000 });
        const answered = new Map(r.results.map((x) => [x.client_uuid, x]));
        const refused: FailedOp[] = [];
        for (const op of batch) {
          const res = answered.get(op.client_uuid);
          if (!res) continue;
          if (res.status === "rejected" || (res.status === "duplicate" && res.original_status === "rejected")) {
            refused.push({ ...op, error: res.error?.message ?? "Refused by the server", failed_at: new Date().toISOString() });
          }
        }
        const done = new Set(batch.filter((o) => answered.has(o.client_uuid)).map((o) => o.client_uuid));
        if (!done.size) break; // nothing answered: try again later
        sent += done.size;
        if (refused.length) updateFailed((all) => [...all, ...refused.filter((f) => !all.some((x) => x.client_uuid === f.client_uuid))]);
        updatePending((ops) => ops.filter((o) => !done.has(o.client_uuid)));
        set({ online: true });
      }
    } catch (e) {
      if (e instanceof NetworkError) set({ online: false });
      else if (!(e instanceof ApiError)) throw e;
      // ApiError (401, server error): keep everything and try again later
    } finally {
      releaseLock();
      flushing = null;
      set({ sending: false });
    }
    if (sent) await loadCatalog().catch(() => undefined);
    if (again) {
      again = false;
      await flush();
    }
  })();
  return flushing;
}

/** Remove a refused sale from the list once someone has read why. */
export function dismissFailed(client_uuid: string) {
  updateFailed((all) => all.filter((f) => f.client_uuid !== client_uuid));
}

async function post(type: Change, payload: Record<string, unknown>, opts: { timeoutMs: number }): Promise<unknown> {
  let res: unknown;
  switch (type) {
    case "sale": // client_uuid lets the server spot the same sale sent twice
      res = await api("/sales", { ...opts, body: payload });
      break;
    case "stock_in":
      res = await api("/stock-in", { ...opts, body: payload });
      break;
    case "push":
      res = await api(`/batches/${payload.batch_id}/push`, {
        ...opts, body: { active: payload.active, discount_bp: payload.discount_bp ?? 0 },
      });
      break;
    case "product_update":
      res = await api(`/products/${payload.product_id}`, { ...opts, method: "PATCH", body: payload.changes });
      break;
  }
  return res;
}

let started = false;
let retry: ReturnType<typeof setTimeout> | null = null;

/** Keep the data fresh while the app is open (call once, after sign-in). */
export function startLive() {
  if (started) return;
  started = true;
  const tick = async () => {
    if (retry) { clearTimeout(retry); retry = null; }
    if (document.visibilityState === "hidden" && !storedPending().length) return;
    await loadCatalog().catch(() => undefined);
    if (!state.online) retry = setTimeout(() => void tick(), 10_000);
  };
  setInterval(() => void tick(), 30_000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void tick(); });
  window.addEventListener("online", () => void tick());
  window.addEventListener("offline", () => set({ online: false }));
  void tick();
}
