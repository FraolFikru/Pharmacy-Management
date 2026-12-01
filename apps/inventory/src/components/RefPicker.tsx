import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useT } from "../lib/i18n";
import type { RefMed } from "../lib/types";
import { Badge, Button, SearchBox } from "./ui";

/** Access / Watch / Reserve (antibiotics) and Controlled badges for an EFDA list entry. */
export function RefBadges({ r }: { r: Pick<RefMed, "aware" | "controlled"> }) {
  const t = useT();
  return (
    <>
      {r.aware && <Badge tone={r.aware === "Access" ? "up" : r.aware === "Watch" ? "warn" : "down"}>{t(r.aware)}</Badge>}
      {r.controlled && <Badge tone="down" icon="shield">{t("Controlled")}</Badge>}
    </>
  );
}

/** One line describing an EFDA list entry: generic · form strengths · section. */
export function RefLine({ r }: { r: RefMed }) {
  return (
    <span className="ref-line">
      <strong>{r.generic}</strong>
      <small>{r.form}{r.strengths && ` ${r.strengths}`} · {r.section_name} <span className="mono">{r.section}</span></small>
    </span>
  );
}

/**
 * Search the EFDA List of Medicines for Community Pharmacy and pick an entry.
 * Every word typed must appear in the generic name or the dosage form ("amox caps").
 */
export function RefPicker({ initialQuery = "", onPick, onCancel, autoFocus = true }: {
  initialQuery?: string; onPick: (r: RefMed) => void; onCancel?: () => void; autoFocus?: boolean;
}) {
  const t = useT();
  const [q, setQ] = useState(initialQuery);
  const [rows, setRows] = useState<RefMed[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const s = q.trim();
    if (!s) { setRows([]); return; }
    const mine = ++seq.current;
    const id = setTimeout(() => {
      api<{ medicines: RefMed[]; total: number }>(`/reference-medicines?q=${encodeURIComponent(s)}&limit=25`)
        .then((d) => { if (mine === seq.current) { setRows(d.medicines); setTotal(d.total); setError(null); } })
        .catch((e: Error) => mine === seq.current && setError(e.message));
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  return (
    <div className="ref-picker">
      <div className="row wrap">
        <SearchBox className="grow" autoFocus={autoFocus} value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={t("Find the generic on the EFDA list, e.g. amoxicillin capsule")}
          onKeyDown={(e) => { if (e.key === "Enter" && rows[0]) { e.preventDefault(); onPick(rows[0]); } }} />
        {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>}
      </div>
      {q.trim() && (
        <ul className="pick-list">
          {error && <li className="muted" style={{ padding: 10 }}>{error}</li>}
          {!error && rows.length === 0 && (
            <li className="muted" style={{ padding: 10 }}>{t("Not on the EFDA list. Check the spelling, or search by the generic name.")}</li>
          )}
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPick(r)}>
                <RefLine r={r} />
                <span className="row" style={{ gap: 6 }}><RefBadges r={r} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted ref-source">
        {t("EFDA List of Medicines for Community Pharmacy, 5th edition (2021)")}{total ? ` · ${t("{n} entries", { n: total.toLocaleString() })}` : ""}
      </p>
    </div>
  );
}
