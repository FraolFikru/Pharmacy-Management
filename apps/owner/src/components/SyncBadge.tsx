// GENERATED from apps/shared/src/components/SyncBadge.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useT } from "../lib/i18n";
import { useSync } from "../lib/session";
import { cx } from "./ui";

/** Online / Offline pill in the top bar, with sales waiting to be sent and sales the server refused. */
export function SyncPill() {
  const { online, pending, failed, sending } = useSync();
  const t = useT();
  const n = pending.length;
  const label = n
    ? online ? t("Sending {n}…", { n }) : t("Offline · {n} waiting", { n })
    : online ? t("Online") : t("Offline");
  const title = n
    ? t("{n} sale(s) made offline are saved on this computer and will be sent when the server answers.", { n })
    : online ? t("Connected to the server") : t("Can't reach the server");
  return (
    <div className="sync-wrap">
      <span className={cx("sync-pill", (!online || n > 0) && "offline")} title={title}>
        <span className={cx("dot", (sending || (n > 0 && online)) && "pulse")} />
        <span className="label">{label}</span>
        {failed.length > 0 && <span className="bad" title={t("Sales not accepted by the server: see Today's sales")}>{failed.length}</span>}
      </span>
    </div>
  );
}
