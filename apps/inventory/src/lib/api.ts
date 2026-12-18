// GENERATED from apps/shared/src/lib/api.ts. Edit it there, then run: node apps/shared/sync.mjs
import { dateLocale } from "./i18n";
import { CHOSEN, serverTrouble } from "./pharmacy";
import type { User } from "./types";

// Every pharmacy has its own database, so the apps have no server address built
// in. It comes from, in this order:
// - the desktop app: the address saved on that PC when it was set up, which the
//   desktop app hands to the page as window.SEER_CONFIG before the app starts;
// - a website for one pharmacy: VITE_API_URL, set when the site is built;
// - a website for every pharmacy (built with VITE_CONTROL_URL): the pharmacy
//   this browser was set up for with its pharmacy code (pharmacy.ts);
// - development (npm run dev): none needed, Vite passes /api on to :8000.
// A website with none of these opens on a "which pharmacy?" or "not connected"
// screen instead of guessing (main.tsx), and on Vercel the build stops (vite.config.ts).
declare global {
  interface Window { SEER_CONFIG?: { apiUrl?: string | null } }
}

/** The server this copy of the app talks to: "" = the page's own address (development), null = none set. */
export function serverAddress(
  desktop: string | null | undefined, built: string | undefined, chosen: string | null | undefined, dev: boolean,
): string | null {
  const url = (desktop || built || chosen || "").trim().replace(/\/+$/, "");
  if (url) return url;
  return dev ? "" : null;
}

export const SERVER = serverAddress(
  typeof window === "undefined" ? undefined : window.SEER_CONFIG?.apiUrl,
  import.meta.env.VITE_API_URL as string | undefined,
  CHOSEN?.apiUrl,
  import.meta.env.DEV,
);

/** A pharmacy's server that can't be reached, or says the pharmacy isn't there, may have moved. */
const MOVED_AWAY = new Set(["unknown_pharmacy", "pharmacy_suspended"]);
const BASE = SERVER ?? "";
const NOT_CONNECTED = "This app isn't connected to a pharmacy server.";

export const SESSION_KEY = "pm.session";

export interface Session {
  token: string;
  user: User;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: unknown) {
    super(message);
  }
}

/** Thrown when the request never reached the server (offline, DNS, CORS, timeout). */
export class NetworkError extends Error {
  constructor(message: string, public timedOut = false) {
    super(message);
  }
}

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* private mode: the session lives in memory only */
  }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; timeoutMs?: number; raw?: boolean } = {},
): Promise<T> {
  if (SERVER === null) throw new Error(NOT_CONNECTED); // never a NetworkError: nothing may wait in the offline queue for no server
  const session = loadSession();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 12_000);
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      method: opts.method ?? (opts.body ? "POST" : "GET"),
      headers: {
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch {
    serverTrouble();
    throw new NetworkError(ctrl.signal.aborted ? "The server took too long to answer" : "Can't reach the server", ctrl.signal.aborted);
  } finally {
    clearTimeout(timer);
  }
  if (opts.raw && res.ok) return (await res.text()) as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } }).error ?? {};
    if (res.status === 401 && path !== "/auth/login") onUnauthorized?.();
    if (err.code && MOVED_AWAY.has(err.code)) serverTrouble();
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `Request failed (${res.status})`, data);
  }
  return data as T;
}

/** Download a file from the API (with the sign-in) and save it under `filename`. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  if (SERVER === null) throw new Error(NOT_CONNECTED);
  const session = loadSession();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90_000);
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, { headers: session ? { Authorization: `Bearer ${session.token}` } : {}, signal: ctrl.signal });
  } catch {
    serverTrouble();
    throw new NetworkError(ctrl.signal.aborted ? "The server took too long to answer" : "Can't reach the server", ctrl.signal.aborted);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = (data as { error?: { code?: string; message?: string } }).error ?? {};
    if (res.status === 401) onUnauthorized?.();
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `Request failed (${res.status})`, data);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Shop-local (Addis Ababa, UTC+3) calendar date from the device clock. */
export function shopToday(): string {
  return new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
}

export const shopMonth = () => shopToday().slice(0, 7);

export function localTime(iso: string) {
  return new Date(iso).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Addis_Ababa" });
}

export function localDateTime(iso: string) {
  return new Date(iso).toLocaleString(dateLocale(), {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Addis_Ababa",
  });
}
