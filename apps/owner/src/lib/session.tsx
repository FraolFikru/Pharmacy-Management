import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { api, loadSession, saveSession, setUnauthorizedHandler } from "./api";
import type { Session } from "./api";
import type { User } from "./types";
import { loadCatalog, startSync, syncStore } from "./outbox";

interface Ctx {
  session: Session | null;
  checking: boolean;
  ambient: boolean; // logged in automatically because login is turned off
  login: (username: string, pin: string) => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: string) => boolean;
}

const SessionContext = createContext<Ctx | null>(null);
const AMBIENT = "ambient"; // sentinel token when the server has login turned off

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      saveSession(null);
      setSession(null);
    });
  }, []);

  // On startup, ask the server who we are. If login is turned off the server
  // answers with the owner and we go straight in; otherwise show the PIN screen.
  useEffect(() => {
    let alive = true;
    // Free hosting (Render) sleeps when idle: the first call after a quiet spell
    // can take ~a minute. Keep trying so the shop sees "Starting up…" instead of
    // a sign-in screen it cannot get past.
    (async () => {
      for (let attempt = 0; attempt < 4 && alive; attempt++) {
        try {
          const r = await api<{ user: User; login_required: boolean }>("/auth/me", { timeoutMs: 30_000 });
          if (!alive) return;
          if (!r.login_required) {
            const s = { token: AMBIENT, user: r.user };
            saveSession(s);
            setSession(s);
          }
          break; // the server answered: either we are in, or it wants a PIN
        } catch {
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
    if (!session) return;
    startSync();
    void loadCatalog().catch(() => undefined);
  }, [session]);

  const login = useCallback(async (username: string, pin: string) => {
    // Free hosting (Render) sleeps when idle and needs up to ~60 s to wake up.
    const s = await api<Session>("/auth/login", { body: { username, pin }, timeoutMs: 75_000 });
    saveSession(s);
    setSession(s);
  }, []);

  const logout = useCallback(async () => {
    // Queued sales are kept on this device and sync on the next login.
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    saveSession(null);
    setSession(null);
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      session,
      checking,
      ambient: session?.token === AMBIENT,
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

export const useSync = () => useSyncExternalStore(syncStore.subscribe, syncStore.get);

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
