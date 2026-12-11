// GENERATED from apps/shared/src/components/TempReminder.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useT } from "../lib/i18n";
import { useSession } from "../lib/session";
import { fmtC, notifyIfDue, rangeText, recordTemperature, useTempStatus } from "../lib/temperature";
import { Icon } from "./Icon";
import { Button, cx } from "./ui";

/**
 * Banner at the top of the Counter and Inventory apps when a fridge check is due,
 * or when the last reading was outside the range. The reading can be typed right
 * here, so the pharmacist doesn't have to leave the screen they are on.
 */
export function TempReminder({ logHref }: { logHref?: string }) {
  const t = useT();
  const { can } = useSession();
  const s = useTempStatus(can("inventory.view"));
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!s?.due) return;
    notifyIfDue(s,
      s.due.state === "overdue" ? t("Fridge temperature check overdue") : t("Fridge temperature check due"),
      t("The {time} check: record the fridge temperature.", { time: s.due.time }));
  }, [s, t]);

  if (!s || (!s.due && !s.out_of_range)) return null;
  const r = s.ranges.fridge;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true); setErr(null);
    try {
      await recordTemperature({ fridge: value });
      setValue("");
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const bad = s.out_of_range || s.due?.state === "overdue";
  return (
    <form className={cx("alert temp-reminder", bad ? "bad" : "warn")} onSubmit={(e) => void save(e)} role="status">
      <Icon name="thermometer" />
      <div className="temp-reminder-text">
        {s.due ? (
          <strong>{s.due.state === "overdue"
            ? t("Fridge check overdue — it was due at {time}.", { time: s.due.time })
            : t("Fridge check due ({time}).", { time: s.due.time })}</strong>
        ) : null}
        {s.out_of_range && s.last_fridge && (
          <span>{t("Last fridge reading {v} is outside {range}. Protect the cold-chain medicines and check again.", {
            v: fmtC(s.last_fridge.reading_c), range: rangeText(r) })}</span>
        )}
        {err && <span className="temp-err">{err}</span>}
      </div>
      <label className="temp-quick">
        <input inputMode="decimal" placeholder={t("Fridge °C")} value={value} aria-label={t("Fridge temperature in °C")}
          onChange={(e) => setValue(e.target.value.replace(/[^\d.,-]/g, "").slice(0, 6))} />
      </label>
      <Button type="submit" size="sm" variant="primary" disabled={busy || !value.trim()}>{busy ? t("Saving…") : t("Save")}</Button>
      {logHref && <a className="alert-btn" href={logHref}>{t("Log")}</a>}
    </form>
  );
}
