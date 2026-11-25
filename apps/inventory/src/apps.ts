/**
 * SEER Pharmacy · Inventory app. One of three standalone apps (counter,
 * inventory, owner) that share one API and database, like SEER's restaurant apps.
 *
 * Each app links to the other two once the owner saves their addresses in the
 * Owner app (Settings → App addresses). VITE_COUNTER_URL, VITE_INVENTORY_URL and
 * VITE_OWNER_URL work as a build-time fallback.
 */

export type Page = "counter" | "stock" | "inventory" | "dashboard" | "tax" | "payroll" | "settings" | "help";
export type AppId = "counter" | "inventory" | "owner";

interface AppDef {
  name: string; // shown under the SEER logo and in the browser tab
  icon: string;
  pages: Page[]; // first page is where the app opens
}

export const APPS: Record<AppId, AppDef> = {
  counter: { name: "Counter", icon: "cart", pages: ["counter", "help"] },
  inventory: { name: "Inventory", icon: "box", pages: ["inventory", "stock", "help"] },
  owner: { name: "Owner", icon: "bars", pages: ["dashboard", "tax", "payroll", "settings", "help"] },
};

const env = import.meta.env as Record<string, string | undefined>;

/** The app this build is, or null for the all-in-one build. */
export const CURRENT_APP: AppId | null = "inventory";

const URLS: Record<AppId, string | undefined> = {
  counter: env.VITE_COUNTER_URL,
  inventory: env.VITE_INVENTORY_URL,
  owner: env.VITE_OWNER_URL,
};

const SAVED_KEY = "pm.appurls";

/** Addresses from the server's settings, kept for offline starts. */
function saved(): Partial<Record<AppId, string>> {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || "{}") as Partial<Record<AppId, string>>;
  } catch {
    return {};
  }
}

let store = saved();
const listeners = new Set<() => void>();

/** Called when /settings arrives. Returns true when something changed. */
export function setAppUrls(s: Record<string, string | undefined>): boolean {
  const next: Partial<Record<AppId, string>> = {};
  for (const id of Object.keys(APPS) as AppId[]) {
    const u = (s[`app_url_${id}`] || "").trim();
    if (u) next[id] = u;
  }
  if (JSON.stringify(next) === JSON.stringify(store)) return false;
  store = next;
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  listeners.forEach((f) => f());
  return true;
}

export function onAppUrlsChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function appUrl(id: AppId): string | null {
  const u = (store[id] || URLS[id] || "").trim();
  return u ? u.replace(/\/$/, "") : null;
}

/** Is this page part of the current build? */
export function hasPage(p: Page): boolean {
  return CURRENT_APP ? APPS[CURRENT_APP].pages.includes(p) : true;
}

/** The other apps this one can link to (only those with an address set). */
export function otherApps(): { id: AppId; name: string; icon: string; url: string }[] {
  if (!CURRENT_APP) return [];
  return (Object.keys(APPS) as AppId[])
    .filter((id) => id !== CURRENT_APP)
    .flatMap((id) => {
      const url = appUrl(id);
      return url ? [{ id, name: APPS[id].name, icon: APPS[id].icon, url }] : [];
    });
}

/**
 * Link to a page: inside this app it's a hash link; if the page lives in
 * another app, it points at that app's address. Null when there's nowhere to go.
 */
export function pageHref(p: Page): string | null {
  if (hasPage(p)) return `#/${p}`;
  const owner = (Object.keys(APPS) as AppId[]).find((id) => APPS[id].pages.includes(p) && p !== "help");
  const url = owner ? appUrl(owner) : null;
  return url ? `${url}/#/${p}` : null;
}
