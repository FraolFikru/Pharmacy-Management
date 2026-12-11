// GENERATED from apps/shared/src/lib/api.ts. Edit it there, then run: node apps/shared/sync.mjs
import { dateLocale } from "./i18n";
import type { User } from "./types";

// The cloud API, unless VITE_API_URL says otherwise. In dev, Vite proxies /api to :8000.
const CLOUD_API = "https://pharmacy-management-0dwy.onrender.com";
const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? (import.meta.env.DEV ? "" : CLOUD_API))
  .replace(/\/$/, "");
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
    /* private mode — session lives in memory only */
  }
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; timeoutMs?: number; raw?: boolean } = {},
): Promise<T> {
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
    throw new NetworkError(ctrl.signal.aborted ? "The server took too long to answer" : "Can't reach the server", ctrl.signal.aborted);
  } finally {
    clearTimeout(timer);
  }
  if (opts.raw && res.ok) return (await res.text()) as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } }).error ?? {};
    if (res.status === 401 && path !== "/auth/login") onUnauthorized?.();
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `Request failed (${res.status})`, data);
  }
  return data as T;
}

/** Download a file from the API (with the sign-in) and save it under `filename`. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const session = loadSession();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90_000);
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, { headers: session ? { Authorization: `Bearer ${session.token}` } : {}, signal: ctrl.signal });
  } catch {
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
