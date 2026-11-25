import { useT } from "../lib/i18n";
import { useSync } from "../lib/session";
import { cx } from "./ui";

/** Online / "Can't reach the server" pill in the top bar. */
export function SyncPill() {
  const { online } = useSync();
  const t = useT();
  return (
    <div className="sync-wrap">
      <span className={cx("sync-pill", !online && "offline")} title={online ? t("Connected to the server") : t("Can't reach the server")}>
        <span className="dot" />
        <span className="label">{online ? t("Online") : t("Offline")}</span>
      </span>
    </div>
  );
}
