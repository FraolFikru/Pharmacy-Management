import { useEffect, useRef, useState } from "react";
import { localDateTime } from "../lib/api";
import { useT } from "../lib/i18n";
import { dismissRejected, flush } from "../lib/outbox";
import { useSync } from "../lib/session";
import { Icon } from "./Icon";
import { Button, cx } from "./ui";

/** Online / Offline (queued count) pill — styled like SEER's "low stock" chip. */
export function SyncPill() {
  const s = useSync();
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const label = s.online
    ? s.syncing ? t("Syncing…") : s.pending ? t("Online · {n} to sync", { n: s.pending }) : t("Online")
    : s.pending ? t("Offline · {n} queued", { n: s.pending }) : t("Offline");

  return (
    <div className="sync-wrap" ref={ref}>
      <button className={cx("sync-pill", !s.online && "offline")} onClick={() => setOpen((o) => !o)} aria-expanded={open} title={t("Sync status")}>
        <span className={cx("dot", s.syncing && "pulse")} />
        <span className="label">{label}</span>
        {s.rejected.length > 0 && <span className="bad">{s.rejected.length}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog">
          <p style={{ color: "var(--text)" }}>
            {s.online
              ? t("Connected. Sales and stock changes go to the server right away.")
              : t("No connection. Keep selling — everything is saved on this device and syncs automatically when the internet is back.")}
          </p>
          <p>{t("{n} waiting · last sync {when}", { n: s.pending, when: s.lastSync ? localDateTime(s.lastSync) : "—" })}</p>
          {s.online && s.pending > 0 && <Button size="sm" icon="refresh" onClick={() => void flush()}>{t("Sync now")}</Button>}
          {s.rejected.map((op) => (
            <div key={op.client_uuid} className="rej">
              <strong>{op.label}</strong>
              <span>{op.error?.message}</span>
              <div style={{ marginTop: 6 }}>
                <Button size="sm" variant="ghost" icon="x" onClick={() => void dismissRejected(op.client_uuid)}>{t("Dismiss")}</Button>
              </div>
            </div>
          ))}
          {s.rejected.length > 0 && <p style={{ marginTop: 8 }}><Icon name="info" className="faint" /> {t("These were not accepted by the server.")}</p>}
        </div>
      )}
    </div>
  );
}
