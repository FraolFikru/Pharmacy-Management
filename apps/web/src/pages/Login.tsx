import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Alert, Button, Input, cx } from "../components/ui";
import { NetworkError } from "../lib/api";
import { LANGS, setLang, usePrefs, useT } from "../lib/i18n";
import { useSession } from "../lib/session";

export default function Login() {
  const t = useT();
  const prefs = usePrefs();
  const { login } = useSession();
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!busy) return setSlow(false);
    const id = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(id);
  }, [busy]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!username || pin.length < 4) return;
    setBusy(true); setError(null);
    try {
      await login(username, pin);
    } catch (err) {
      setError(err instanceof NetworkError
        ? err.timedOut ? t("The server didn't answer in time. Check the internet and try again.") : t("Can't reach the server. Check the internet connection.")
        : (err as Error).message);
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  const press = (k: string) => (k === "⌫" ? setPin((p) => p.slice(0, -1)) : pin.length < 8 && setPin((p) => p + k));

  return (
    <div className="signin-wrap">
      <form onSubmit={submit} className="panel signin-card">
        <div className="brand">
          <img className="brand-logo" src="/logo-light.png" alt="" />
          <img className="brand-logo dark-only" src="/logo-dark.png" alt="" />
          <span className="brand-text"><strong>SEER</strong><small>{t("Pharmacy")}</small></span>
        </div>
        <h1>{t("Sign in")}</h1>
        <Input autoFocus autoCapitalize="none" autoComplete="username" placeholder={t("Username")} value={username} onChange={(e) => setUsername(e.target.value)} />
        <div className="pin-dots" aria-hidden="true">
          {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => <i key={i} className={cx(i < pin.length && "on")} />)}
        </div>
        <input className="sr-only" inputMode="numeric" autoComplete="current-password" value={pin} aria-label="PIN"
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
        <div className="keypad">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((k) =>
            k ? <button type="button" key={k} onClick={() => press(k)}>{k}</button> : <span key="blank" />)}
        </div>
        {busy && slow && <Alert tone="info">{t("Waking up the server… this can take up to a minute the first time.")}</Alert>}
        {error && <Alert tone="bad">{error}</Alert>}
        <Button type="submit" variant="primary" size="lg" block disabled={busy || !username || pin.length < 4}>
          {busy ? t("Checking…") : t("Sign in")}
        </Button>
        <div className="seg-toggle" style={{ alignSelf: "center" }}>
          {LANGS.map((l) => (
            <button type="button" key={l.code} className={cx(prefs.lang === l.code && "active")} onClick={() => setLang(l.code)}>{l.short}</button>
          ))}
        </div>
      </form>
    </div>
  );
}
