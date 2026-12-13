// GENERATED from apps/shared/src/pages/PickPharmacy.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Alert, Button, cx } from "../components/ui";
import { LANGS, setLang, usePrefs, useT } from "../lib/i18n";
import { connectPharmacy } from "../lib/pharmacy";
import type { Problem } from "../lib/pharmacy";

const PROBLEMS: Record<Problem, string> = {
  "code-empty": "Enter the pharmacy code.",
  "code-invalid": "That isn't a pharmacy code. A code looks like 7K2Q-9XMD.",
  "unknown-code": "There is no pharmacy with this code. Check it with the pharmacy owner.",
  suspended: "This pharmacy's SEER account is suspended. Please contact SEER.",
  "bad-lookup": "SEER's answer couldn't be read. Reload the page or contact SEER.",
  "control-unreachable": "Can't reach SEER to look up the code. Check the internet connection.",
  "control-timeout": "SEER didn't answer in time. Check the internet and try again.",
  "pharmacy-unreachable": "Can't reach the server. Check the internet connection.",
  "pharmacy-timeout": "The server didn't answer in time. Check the internet and try again.",
  "pharmacy-not-pharmacy": "The pharmacy's server didn't answer properly. Please contact SEER.",
};

/**
 * A website for every pharmacy, opened for the first time in this browser:
 * which pharmacy is it for? The code SEER gave the pharmacy is looked up in
 * SEER Control and kept in this browser. A link can fill it in: ?pharmacy=7K2Q-9XMD.
 */
export default function PickPharmacy() {
  const t = useT();
  const prefs = usePrefs();
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get("pharmacy") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!busy) return setSlow(false);
    const id = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(id);
  }, [busy]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await connectPharmacy(code);
      if (!r.ok) return setError(t(PROBLEMS[r.reason]));
      // Open the app for this pharmacy (without the code in the address).
      if (location.search) location.replace(location.pathname + location.hash);
      else location.reload();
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
        <h1>{t("Which pharmacy?")}</h1>
        <p className="muted-note">{t("Enter the pharmacy code SEER gave you. You only do this once in this browser.")}</p>
        <label className="signin-field">
          <span>{t("Pharmacy code")}</span>
          <input className="code-input" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false}
            maxLength={24} placeholder="7K2Q-9XMD" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        {busy && slow && <Alert tone="info">{t("Looking up the pharmacy and checking its server… this can take up to a minute.")}</Alert>}
        {error && <Alert tone="bad">{error}</Alert>}
        <Button type="submit" variant="primary" size="lg" block disabled={busy}>
          {busy ? t("Checking…") : t("Connect")}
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
