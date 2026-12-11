// GENERATED from apps/shared/src/lib/session.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { api, ApiError, loadSession, saveSession, SESSION_KEY, setUnauthorizedHandler } from "./api";
import type { Session } from "./api";
import type { User } from "./types";
import { liveStore, startLive } from "./live";

interface Ctx {
  session: Session | null;
  checking: boolean; // checking a saved sign-in with the server
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: string) => boolean;
}

const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  // A saved sign-in opens the app straight away (also with no internet); it is
  // checked with the server in the background, and only a real "no" signs out.
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      saveSession(null);
      setSession(null);
    });
  }, []);

  // Signed in or out in another window of the same site (another tab, or
  // another app in the desktop app): follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === SESSION_KEY) setSession(loadSession());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Wake the server as soon as the page opens (free hosting sleeps when idle),
  // so it is usually ready by the time someone has typed their username.
  useEffect(() => {
    void api("/health", { timeoutMs: 75_000 }).catch(() => undefined);
  }, []);

  // A saved sign-in: confirm it with the server in the background. Keep trying
  // while the server wakes up; only a real "no" (401) sends you back to sign in.
  useEffect(() => {
    if (!loadSession()) return;
    let alive = true;
    (async () => {
      for (let attempt = 0; attempt < 4 && alive; attempt++) {
        try {
          const r = await api<{ user: User }>("/auth/me", { timeoutMs: 30_000 });
          const s = loadSession();
          if (alive && s) {
            const next = { ...s, user: r.user };
            saveSession(next);
            setSession(next);
          }
          break;
        } catch (e) {
          if (e instanceof ApiError) break; // 401: the unauthorized handler signs out
          if (attempt < 3) await new Promise((r) => setTimeout(r, 2_000));
        }
      }
      if (alive) setChecking(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (session && !checking) startLive();
  }, [session, checking]);

  const login = useCallback(async (username: string, password: string) => {
    // Free hosting (Render) sleeps when idle and needs up to ~60 s to wake up.
    // The server checks a password or a PIN against the same stored secret.
    const s = await api<Session>("/auth/login", { body: { username: username.trim(), password }, timeoutMs: 75_000 });
    saveSession(s);
    setSession(s);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    saveSession(null);
    setSession(null);
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      session,
      checking,
      login,
      logout,
      can: (p) => !!session?.user.permissions.includes(p),
    }),
    [session, checking, login, logout],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession outside provider");
  return ctx;
}

/** Live data: { online, lastSync, catalog }. */
export const useSync = () => useSyncExternalStore(liveStore.subscribe, liveStore.get);

/** Fetch helper for online-only owner screens. */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    api<T>(path)
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}
