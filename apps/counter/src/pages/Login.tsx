// GENERATED from apps/shared/src/pages/Login.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Alert, Button, cx } from "../components/ui";
import { ApiError, NetworkError } from "../lib/api";
import { LANGS, setLang, usePrefs, useT } from "../lib/i18n";
import { CHOSEN } from "../lib/pharmacy";
import { useSession } from "../lib/session";


/** Sign in, like the SEER apps: username + password (or PIN). `note` says who the app is for. */
export default function Login({ note }: { note: string }) {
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
    if (!username.trim() || !pin) {
      setError(t("Enter your username and password or PIN."));
      return;
    }
    setBusy(true); setError(null);
    try {
      await login(username, pin);
    } catch (err) {
      setError(err instanceof NetworkError
        ? err.timedOut ? t("The server didn't answer in time. Check the internet and try again.") : t("Can't reach the server. Check the internet connection.")
        : err instanceof ApiError && err.status === 401 ? t("Wrong username or password.")
        : (err as Error).message);
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="signin-wrap">
      <form onSubmit={submit} className="panel signin-card" noValidate>
        <div className="brand">
          <img className="brand-logo" src="/logo-light.png" alt="SEER" />
          <img className="brand-logo dark-only" src="/logo-dark.png" alt="SEER" />
          <span className="brand-text"><strong>SEER</strong><small>{t("Pharmacy")}</small></span>
        </div>
        <h1>{t("Sign in")}</h1>
        <p className="muted-note">{t(note)}</p>
        <label className="signin-field">
          <span>{t("Username")}</span>
          <input autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="signin-field">
          <span>{t("Password or PIN")}</span>
          <input type="password" autoComplete="current-password" maxLength={72}
            value={pin} onChange={(e) => setPin(e.target.value)} />
        </label>
        {busy && slow && <Alert tone="info">{t("Starting the server… this can take up to a minute after a quiet period.")}</Alert>}
        {error && <Alert tone="bad">{error}</Alert>}
        <Button type="submit" variant="primary" size="lg" block disabled={busy}>
          {busy ? t("Signing in…") : t("Sign in")}
        </Button>
        <div className="seg-toggle" style={{ alignSelf: "center" }}>
          {LANGS.map((l) => (
            <button type="button" key={l.code} className={cx(prefs.lang === l.code && "active")} onClick={() => setLang(l.code)}>{l.short}</button>
          ))}
        </div>
        {CHOSEN && (
          // Only the shop's name: its code and switching pharmacy are for SEER's team (?setup link).
          CHOSEN.name ? <p className="signin-pharmacy">{CHOSEN.name}</p> : null
        )}
      </form>
    </div>
  );
}
