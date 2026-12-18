// GENERATED from apps/shared/src/lib/pharmacy.ts. Edit it there, then run: node apps/shared/sync.mjs
// Which pharmacy a website is for, when one set of websites serves every pharmacy.
//
// A website built with VITE_CONTROL_URL (SEER Control's address) instead of one
// pharmacy's VITE_API_URL asks for the pharmacy code the first time it is opened
// in a browser (pages/PickPharmacy.tsx), looks it up in SEER Control and keeps
// the answer in this browser ("pm.pharmacy"). After that it follows the
// pharmacy: when the site is opened, and when the pharmacy's server stops
// answering, it asks SEER Control where the pharmacy is now and moves there by
// itself (same sign-in, same data: it is the same database). SEER Control being
// away never stops a pharmacy: the site keeps the address it has.
//
// The desktop app (desktop/main.js follows moves itself) and websites built for
// one pharmacy (VITE_API_URL) don't use any of this.

export const PHARMACY_KEY = "pm.pharmacy";
const CHECKED_KEY = "pm.pharmacy.checked"; // when SEER Control was last asked

/** One pharmacy's data in this browser: it goes when the browser is set up for another pharmacy. */
export const PHARMACY_DATA = ["pm.session", "pm.catalog", "pm.shop", "pm.suppliers", "pm.outbox.lock", "pm.temp-notified", PHARMACY_KEY, CHECKED_KEY];

export interface Pharmacy { code: string; name: string; apiUrl: string }

/** "7k2q 9xmd", "7K2Q-9XMD" -> "7K2Q9XMD" (the same rule as the pharmacy server and SEER Control), or null. */
export function normalizeCode(raw: unknown): string | null {
  const s = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{4,20}$/.test(s) ? s : null;
}

/** "7K2Q9XMD" -> "7K2Q-9XMD", how a code is shown and printed. */
export const displayCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\]|.+\.local)$/i;

/**
 * A server address as SEER Control or a build setting gives it, cleaned up:
 * https only (plain http just for this computer or the shop's own network), no
 * trailing "/" or "/api". null if it isn't one. The same rule as desktop/server.js.
 */
export function cleanAddress(raw: unknown): string | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!u.hostname || u.username || u.password || u.search || u.hash) return null;
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL.test(u.hostname))) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\/api$/i, "")}`;
}

const has = (s: unknown) => typeof s === "string" && s.trim() !== "";

/** SEER Control's address when this website serves every pharmacy (built with VITE_CONTROL_URL), else null. */
export const CONTROL: string | null =
  (typeof window !== "undefined" && window.SEER_CONFIG) || has(import.meta.env.VITE_API_URL)
    ? null // the desktop app, or a website for one pharmacy: the server is fixed
    : cleanAddress(import.meta.env.VITE_CONTROL_URL);

function readChosen(): Pharmacy | null {
  try {
    const p = JSON.parse(localStorage.getItem(PHARMACY_KEY) ?? "null") as Partial<Pharmacy> | null;
    const code = normalizeCode(p?.code);
    const apiUrl = cleanAddress(p?.apiUrl);
    return code && apiUrl ? { code, apiUrl, name: typeof p?.name === "string" ? p.name : "" } : null;
  } catch {
    return null;
  }
}

/**
 * Setting a browser up for another pharmacy is for SEER's team, not the shop, so
 * the sign-in page offers no "Change". The team opens the site with ?setup (or
 * ?pharmacy=CODE for another pharmacy): this browser then forgets its pharmacy
 * and asks for a code, unless offline sales are still waiting to be sent.
 */
function setupAsked(): boolean {
  if (typeof location === "undefined") return false;
  const q = new URLSearchParams(location.search);
  if (q.has("setup")) return true;
  const code = normalizeCode(q.get("pharmacy"));
  return !!code && code !== readChosen()?.code;
}

function chosenAtStart(): Pharmacy | null {
  if (!CONTROL) return null;
  if (setupAsked() && !salesWaiting()) {
    forgetPharmacy();
    return null;
  }
  return readChosen();
}

/** The pharmacy this browser was set up for (only on a website for every pharmacy), or null. */
export const CHOSEN: Pharmacy | null = chosenAtStart();

function saveChosen(p: Pharmacy) {
  try {
    localStorage.setItem(PHARMACY_KEY, JSON.stringify(p));
  } catch {
    /* private mode: asked again next time */
  }
}

/** Why a code or a server didn't work. Each has a message in pages/PickPharmacy.tsx. */
export type Problem =
  | "code-empty" | "code-invalid" | "unknown-code" | "suspended" | "bad-lookup"
  | "control-unreachable" | "control-timeout" // SEER Control
  | "pharmacy-unreachable" | "pharmacy-timeout" | "pharmacy-not-pharmacy"; // the pharmacy's server

// "any" on purpose: a JSON answer is checked field by field before it is used.
type Answer = { status: number; body: any } | { error: "timeout" | "unreachable" };

/** GET a JSON answer, with time for a free server to wake up. */
async function getJson(url: string, timeoutMs = 75_000): Promise<Answer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { error: ctrl.signal.aborted ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

type Found = { ok: true; code: string; name: string; status: string; apiUrl: string } | { ok: false; reason: Problem };

/** Ask SEER Control where the pharmacy with this code is. Its answer is checked before it is used. */
export async function lookupPharmacy(code: string): Promise<Found> {
  if (!CONTROL) return { ok: false, reason: "control-unreachable" };
  const r = await getJson(`${CONTROL}/api/lookup/${encodeURIComponent(code)}`);
  if ("error" in r) return { ok: false, reason: r.error === "timeout" ? "control-timeout" : "control-unreachable" };
  if (r.status === 404 && r.body?.error?.code === "unknown_pharmacy") return { ok: false, reason: "unknown-code" };
  if (r.status !== 200) return { ok: false, reason: "control-unreachable" };
  const b = r.body;
  const found = normalizeCode(b?.code);
  const apiUrl = cleanAddress(b?.api_url);
  if (!found || !apiUrl || typeof b?.name !== "string" || typeof b?.status !== "string") return { ok: false, reason: "bad-lookup" };
  return { ok: true, code: found, name: b.name.trim().slice(0, 120), status: b.status, apiUrl };
}

/** Does a pharmacy answer at this address? */
export async function checkServer(apiUrl: string): Promise<{ ok: true } | { ok: false; reason: Problem }> {
  const r = await getJson(`${apiUrl}/api/health`);
  if ("error" in r) return { ok: false, reason: r.error === "timeout" ? "pharmacy-timeout" : "pharmacy-unreachable" };
  if (r.status === 200 && r.body?.ok === true && typeof r.body?.today === "string") return { ok: true };
  return { ok: false, reason: r.body?.error?.code === "pharmacy_suspended" ? "suspended" : "pharmacy-not-pharmacy" };
}

/** Set this browser up for the pharmacy with this code. The page reloads after it to use it. */
export async function connectPharmacy(typed: string): Promise<{ ok: true; pharmacy: Pharmacy } | { ok: false; reason: Problem }> {
  if (!String(typed ?? "").replace(/[\s-]/g, "")) return { ok: false, reason: "code-empty" };
  const code = normalizeCode(typed);
  if (!code) return { ok: false, reason: "code-invalid" };
  const found = await lookupPharmacy(code);
  if (!found.ok) return found;
  if (found.status !== "active") return { ok: false, reason: "suspended" };
  const health = await checkServer(found.apiUrl);
  if (!health.ok) return health;
  const pharmacy = { code: found.code, name: found.name, apiUrl: found.apiUrl };
  saveChosen(pharmacy);
  return { ok: true, pharmacy };
}

/** Offline sales still in this browser: they must reach their pharmacy (or be read at the Counter) before it changes. */
export function salesWaiting(): boolean {
  return ["pm.outbox", "pm.outbox.failed"].some((key) => {
    try {
      return ((JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[]) ?? []).length > 0;
    } catch {
      return true;
    }
  });
}

/** Forget this browser's pharmacy, with its sign-in and saved data. The site asks for a code again. */
export function forgetPharmacy() {
  for (const key of PHARMACY_DATA) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- following the pharmacy
const START_EVERY_MS = 60 * 60_000; // opening the site asks SEER Control at most once an hour
const TROUBLE_EVERY_MS = 10 * 60_000; // a failing server, at most every 10 minutes

/** The page reloads to use the new address as soon as nothing typed in would be lost. */
function reloadWhenIdle() {
  const attempt = () => {
    if (window.seerHasUnsavedWork?.()) setTimeout(attempt, 5000);
    else location.reload();
  };
  attempt();
}

let following = false;
async function follow(how: "start" | "trouble") {
  const here = CHOSEN;
  if (!here || following) return;
  const last = Number(localStorage.getItem(CHECKED_KEY) ?? 0) || 0;
  if (Date.now() - last < (how === "start" ? START_EVERY_MS : TROUBLE_EVERY_MS)) return;
  try { localStorage.setItem(CHECKED_KEY, String(Date.now())); } catch { /* ignore */ }
  following = true;
  try {
    // A failing request: ask SEER Control only if the server's own health check fails too.
    if (how === "trouble" && (await checkServer(here.apiUrl)).ok) return;
    const found = await lookupPharmacy(here.code);
    if (!found.ok || found.code !== here.code || found.status !== "active") return;
    if (readChosen()?.code !== here.code) return; // set up for another pharmacy meanwhile (another tab)
    if (found.apiUrl === here.apiUrl) {
      if (found.name !== here.name) saveChosen({ ...here, name: found.name });
      return;
    }
    if (!(await checkServer(found.apiUrl)).ok) return; // not answering there yet: try again later
    saveChosen({ code: here.code, name: found.name, apiUrl: found.apiUrl });
    reloadWhenIdle();
  } finally {
    following = false;
  }
}

/** Called once when the app opens: check where the pharmacy is, and follow a change made in another tab. */
export function startFollowing() {
  if (!CHOSEN) return;
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== PHARMACY_KEY) return;
    const now = readChosen();
    if (!now || now.code !== CHOSEN?.code || now.apiUrl !== CHOSEN?.apiUrl) reloadWhenIdle();
  });
  void follow("start");
}

/** api.ts calls this when the pharmacy's server can't be reached or says the pharmacy isn't there. */
export function serverTrouble() {
  if (CHOSEN) void follow("trouble");
}
