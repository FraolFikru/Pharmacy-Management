// Offline-first outbox.
//
// Every write (sale, stock-in, push toggle, alert window) is first stored in
// IndexedDB with a client UUID, then flushed to POST /api/sync. The server
// replays ops idempotently, so a flush that dies half-way can simply run again.
// The product catalog is cached too, so the counter keeps selling with no
// internet; queued sales are deducted from the cached stock locally.
import { api, NetworkError, shopToday } from "./api";
import { deductLocally } from "./pricing";
import type { CartLine, Catalog, OutboxOp, SyncResult } from "./types";

const DB_NAME = "pharmacy-offline";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "client_uuid" });
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req.result);
        t.onerror = () => reject(t.error);
      }),
  );
}

const kvGet = <T>(key: string) => tx<T | undefined>("kv", "readonly", (s) => s.get(key));
const kvSet = (key: string, value: unknown) => tx("kv", "readwrite", (s) => s.put(value, key));
const allOps = () => tx<OutboxOp[]>("outbox", "readonly", (s) => s.getAll());
const putOp = (op: OutboxOp) => tx("outbox", "readwrite", (s) => s.put(op));
const deleteOp = (id: string) => tx("outbox", "readwrite", (s) => s.delete(id));

// ---------------------------------------------------------------------------
// Status store (tiny observable; React subscribes via useSyncExternalStore)
// ---------------------------------------------------------------------------
export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  rejected: OutboxOp[];
  lastSync: string | null;
  catalog: Catalog | null;
}

let state: SyncState = { online: navigator.onLine, syncing: false, pending: 0, rejected: [], lastSync: null, catalog: null };
const listeners = new Set<() => void>();

function set(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const syncStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => state,
};

async function refreshCounts() {
  const ops = await allOps();
  set({
    pending: ops.filter((o) => o.status === "pending").length,
    rejected: ops.filter((o) => o.status === "rejected").sort((a, b) => a.created_at.localeCompare(b.created_at)),
  });
}

// ---------------------------------------------------------------------------
// Catalog cache
// ---------------------------------------------------------------------------
export async function loadCatalog(force = false): Promise<Catalog | null> {
  if (!force && state.catalog) return state.catalog;
  try {
    const fresh = await api<Catalog>("/catalog");
    // Re-apply sales still sitting in the outbox — the server hasn't seen them.
    const pendingSales = (await allOps()).filter((o) => o.type === "sale" && o.status === "pending");
    let products = fresh.products;
    for (const op of pendingSales) products = deductLocally(products, op.payload.items as CartLine[], fresh.today);
    const cat = { ...fresh, products };
    await kvSet("catalog", cat);
    set({ catalog: cat, online: true });
    return cat;
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    set({ online: false });
    const cached = (await kvGet<Catalog>("catalog")) ?? null;
    if (cached) set({ catalog: cached });
    return cached;
  }
}

async function saveCatalog(cat: Catalog) {
  set({ catalog: cat });
  await kvSet("catalog", cat);
}

// ---------------------------------------------------------------------------
// Enqueue + flush
// ---------------------------------------------------------------------------
const uuid = () =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16),
      );

export async function enqueue(type: OutboxOp["type"], payload: Record<string, unknown>, label: string): Promise<OutboxOp> {
  const op: OutboxOp = {
    client_uuid: uuid(),
    type,
    payload: { ...payload, offline: !state.online },
    created_at: new Date().toISOString(),
    status: "pending",
    label,
  };
  if (type === "sale") {
    op.payload.sold_at = op.created_at; // device time; server keeps it for offline replays
    if (state.catalog) {
      const today = state.catalog.today > shopToday() ? state.catalog.today : shopToday();
      await saveCatalog({ ...state.catalog, products: deductLocally(state.catalog.products, payload.items as CartLine[], today) });
    }
  }
  await putOp(op);
  await refreshCounts();
  void flush();
  return op;
}

let flushing: Promise<void> | null = null;
export function flush(): Promise<void> {
  flushing ??= doFlush().finally(() => (flushing = null));
  return flushing;
}

async function doFlush() {
  const pending = (await allOps())
    .filter((o) => o.status === "pending")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  if (!pending.length) {
    await refreshCounts();
    return;
  }
  set({ syncing: true });
  try {
    for (let i = 0; i < pending.length; i += 50) {
      const chunk = pending.slice(i, i + 50);
      const res = await api<{ results: SyncResult[] }>("/sync", {
        body: { ops: chunk.map(({ client_uuid, type, payload }) => ({ client_uuid, type, payload })) },
        timeoutMs: 30_000,
      });
      for (const r of res.results) {
        const op = chunk.find((o) => o.client_uuid === r.client_uuid);
        if (!op) continue;
        const rejected = r.status === "rejected" || (r.status === "duplicate" && r.original_status === "rejected");
        if (rejected) await putOp({ ...op, status: "rejected", error: r.error });
        else await deleteOp(op.client_uuid);
      }
    }
    set({ online: true, lastSync: new Date().toISOString() });
    await loadCatalog(true);
  } catch (e) {
    if (e instanceof NetworkError) set({ online: false });
    else console.warn("sync failed", e);
  } finally {
    set({ syncing: false });
    await refreshCounts();
  }
}

export async function dismissRejected(id: string) {
  await deleteOp(id);
  await refreshCounts();
}

/** Ops still waiting — the counter lists queued sales beside today's synced ones. */
export const queuedOps = () => allOps();

// ---------------------------------------------------------------------------
// Connectivity: browser events + a light heartbeat (navigator.onLine lies on
// many shop Wi-Fi routers with no upstream internet).
// ---------------------------------------------------------------------------
let started = false;
export function startSync() {
  if (started) return;
  started = true;
  const ping = async () => {
    try {
      await api("/health", { timeoutMs: 5_000 });
      const wasOffline = !state.online;
      set({ online: true });
      if (wasOffline || state.pending) void flush();
    } catch {
      set({ online: false });
    }
  };
  window.addEventListener("online", ping);
  window.addEventListener("offline", () => set({ online: false }));
  setInterval(ping, 20_000);
  void refreshCounts().then(ping);
}
