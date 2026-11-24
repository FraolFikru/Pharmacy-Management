import { useState } from "react";
import { localDateTime } from "../lib/api";
import { dismissRejected, flush } from "../lib/outbox";
import { useSync } from "../lib/session";
import { cx } from "./ui";

/** Online / Offline (queued count) indicator with the list of rejected ops. */
export function SyncBadge() {
  const s = useSync();
  const [open, setOpen] = useState(false);
  const label = s.online
    ? s.syncing ? "Syncing…" : s.pending ? `Online · ${s.pending} to sync` : "Online"
    : `Offline${s.pending ? ` · ${s.pending} queued` : ""}`;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ring-1",
          s.online ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-amber-50 text-amber-900 ring-amber-300",
        )}
        title="Sync status"
      >
        <span className={cx("h-2 w-2 rounded-full", s.online ? "bg-emerald-500" : "bg-amber-500", s.syncing && "animate-pulse")} />
        {label}
        {s.rejected.length > 0 && <span className="rounded-full bg-rose-600 px-1.5 text-white">{s.rejected.length}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-80 rounded-xl bg-white p-3 text-sm shadow-lg ring-1 ring-slate-200">
          <p className="text-slate-700">
            {s.online
              ? "Connected. Sales and stock changes go to the server right away."
              : "No connection. Keep selling — everything is saved on this device and syncs automatically when the internet is back."}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {s.pending} waiting · last sync {s.lastSync ? localDateTime(s.lastSync) : "—"}
          </p>
          {s.online && s.pending > 0 && (
            <button className="mt-2 text-xs font-medium text-brand-700" onClick={() => void flush()}>Sync now</button>
          )}
          {s.rejected.length > 0 && (
            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              <div className="text-xs font-semibold text-rose-700">Not accepted by the server</div>
              {s.rejected.map((op) => (
                <div key={op.client_uuid} className="rounded-lg bg-rose-50 p-2 text-xs">
                  <div className="font-medium text-slate-800">{op.label}</div>
                  <div className="text-rose-700">{op.error?.message}</div>
                  <button className="mt-1 text-slate-500 underline" onClick={() => void dismissRejected(op.client_uuid)}>
                    Dismiss
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
