// Live data, the SEER way: no offline queue.
//
// - Every change (sale, stock-in, push-to-sell, alert window) goes straight to
//   the server and waits for its answer, so a refused sale shows its reason
//   right away instead of disappearing into a queue.
// - The product list reloads every 30 s while the screen is open, straight away
//   when the tab comes back or the network returns, and 10 s after a failed load
//   (for example while the server is still waking up). Screens that show other
//   data reload when `lastSync` changes, so they follow along.
import { api, NetworkError } from "./api";
import type { Catalog } from "./types";

export interface LiveState {
  online: boolean; // the last call to the server got through
  lastSync: string | null; // when the data was last reloaded
  catalog: Catalog | null;
}

// The last product list is kept on this computer, so the app opens with it
// straight away and still shows products and stock while the internet is down.
const CATALOG_KEY = "pm.catalog";
function cached(): { catalog: Catalog; at: string } | null {
  try {
    const raw = localStorage.getItem(CATALOG_KEY);
    return raw ? (JSON.parse(raw) as { catalog: Catalog; at: string }) : null;
  } catch {
    return null;
  }
}
const saved = cached();

let state: LiveState = {
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  lastSync: saved?.at ?? null,
  catalog: saved?.catalog ?? null,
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

/** Fetch the product list (with stock) from the server. */
export async function loadCatalog(): Promise<Catalog | null> {
  try {
    const cat = await api<Catalog>("/catalog", { timeoutMs: 30_000 });
    const at = new Date().toISOString();
    set({ catalog: cat, online: true, lastSync: at });
    try { localStorage.setItem(CATALOG_KEY, JSON.stringify({ catalog: cat, at })); } catch { /* full: keep the last one */ }
    return cat;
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
 * Send one change to the server and wait for its answer. Throws (with the
 * server's reason) if it is refused or the server can't be reached; the screen
 * shows that message and nothing is saved.
 */
export async function send(type: Change, payload: Record<string, unknown>): Promise<unknown> {
  const opts = { timeoutMs: 30_000 };
  let res: unknown;
  try {
    res = await post(type, payload, opts);
  } catch (e) {
    if (e instanceof NetworkError) set({ online: false });
    throw e;
  }
  set({ online: true });
  void loadCatalog().catch(() => undefined);
  return res;
}

async function post(type: Change, payload: Record<string, unknown>, opts: { timeoutMs: number }): Promise<unknown> {
  let res: unknown;
  switch (type) {
    case "sale": // client_uuid lets the server spot the same sale sent twice
      res = await api("/sales", { ...opts, body: { ...payload, client_uuid: (payload.client_uuid as string | undefined) ?? uuid() } });
      break;
    case "stock_in":
      res = await api("/stock-in", { ...opts, body: { ...payload, client_uuid: (payload.client_uuid as string | undefined) ?? uuid() } });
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
    if (document.visibilityState === "hidden") return;
    await loadCatalog().catch(() => undefined);
    if (!state.online) retry = setTimeout(() => void tick(), 10_000);
  };
  setInterval(() => void tick(), 30_000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void tick(); });
  window.addEventListener("online", () => void tick());
  window.addEventListener("offline", () => set({ online: false }));
  void tick();
}
