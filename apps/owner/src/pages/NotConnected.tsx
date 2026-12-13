// GENERATED from apps/shared/src/pages/NotConnected.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useT } from "../lib/i18n";

/**
 * Shown instead of the app when this copy was built without its pharmacy's
 * server address (VITE_API_URL). Each pharmacy has its own server, so the app
 * never guesses one.
 */
export default function NotConnected() {
  const t = useT();
  return (
    <div className="signin-wrap">
      <div className="panel signin-card">
        <div className="brand">
          <img className="brand-logo" src="/logo-light.png" alt="SEER" />
          <img className="brand-logo dark-only" src="/logo-dark.png" alt="SEER" />
          <span className="brand-text"><strong>SEER</strong><small>{t("Pharmacy")}</small></span>
        </div>
        <h1>{t("Not connected to a pharmacy")}</h1>
        <p className="muted-note">
          {t("This copy of SEER doesn't know which pharmacy server to use, so it can't open. Whoever set it up needs to add the pharmacy's server address (VITE_API_URL) and publish it again.")}
        </p>
      </div>
    </div>
  );
}
