import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Button, Input, Notice } from "../components/ui";
import { NetworkError } from "../lib/api";
import { useSession } from "../lib/session";

export default function Login() {
  const { login } = useSession();
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  // If login takes a while, the server is probably waking up — say so.
  useEffect(() => {
    if (!busy) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, [busy]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!username || pin.length < 4) return;
    setBusy(true);
    setError(null);
    try {
      await login(username, pin);
    } catch (err) {
      setError(err instanceof NetworkError
        ? err.timedOut
          ? "The server didn't answer in time. Check the internet and try again."
          : "Can't reach the server. Check the internet connection. (Log in once while online; after that the counter works offline.)"
        : (err as Error).message);
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  const press = (k: string) => {
    if (k === "⌫") setPin((p) => p.slice(0, -1));
    else if (pin.length < 8) setPin((p) => p + k);
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-b from-brand-50 to-slate-50 p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-lg ring-1 ring-slate-200">
        <div className="mb-6 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="h-10 w-10" />
          <div>
            <h1 className="text-lg font-semibold">Pharmacy & Beauty</h1>
            <p className="text-sm text-slate-500">Log in with your username and PIN</p>
          </div>
        </div>
        <Input
          autoFocus
          autoCapitalize="none"
          autoComplete="username"
          placeholder="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="h-12 text-base"
        />
        <div className="mt-4 flex justify-center gap-3" aria-label="PIN">
          {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
            <span key={i} className={`h-3.5 w-3.5 rounded-full ${i < pin.length ? "bg-brand-700" : "bg-slate-200"}`} />
          ))}
        </div>
        <input
          className="sr-only"
          inputMode="numeric"
          autoComplete="current-password"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
          aria-label="PIN"
        />
        <div className="mt-4 grid grid-cols-3 gap-2">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((k) =>
            k ? (
              <button
                type="button"
                key={k}
                onClick={() => press(k)}
                className="h-14 rounded-xl bg-slate-100 text-xl font-semibold text-slate-800 hover:bg-slate-200 active:bg-slate-300"
              >
                {k}
              </button>
            ) : (
              <span key="blank" />
            ),
          )}
        </div>
        {busy && slow && <div className="mt-4"><Notice tone="blue">Waking up the server… this can take up to a minute the first time.</Notice></div>}
        {error && <div className="mt-4"><Notice tone="red">{error}</Notice></div>}
        <Button type="submit" size="lg" className="mt-4 w-full" disabled={busy || !username || pin.length < 4}>
          {busy ? "Checking…" : "Log in"}
        </Button>
      </form>
    </div>
  );
}
