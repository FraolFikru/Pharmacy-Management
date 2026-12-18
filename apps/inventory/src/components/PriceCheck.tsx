import { useT } from "../lib/i18n";
import type { PriceRow } from "../lib/margin";
import { birr } from "../lib/money";
import { Icon } from "./Icon";
import { Input, cx } from "./ui";

export interface PriceDraft { unit: string; pack: string }

/**
 * The selling-price table used by Stock-In and Inventory → Prices: one row for
 * a strip and one for a box, each with its own profit and margin, because a
 * box is often sold cheaper than its strips.
 */
export function PriceCheck({ rows, upp, baseUnit, packUnit, vatBp, floorBp, editing, draft, onDraft, current, bulkSaving, canOverride }: {
  rows: PriceRow[];
  upp: number;
  baseUnit: string;
  packUnit: string;
  vatBp: number;
  floorBp: number;
  editing: boolean;
  draft: PriceDraft;
  onDraft: (d: PriceDraft) => void;
  current: { unit: number; pack: number } | null;
  bulkSaving: number | null;
  canOverride: boolean;
}) {
  const t = useT();
  const floor = floorBp / 100;
  const label = (r: PriceRow) => (r.key === "unit"
    ? { main: t("1 {u}", { u: t(baseUnit) }), sub: null }
    : { main: t("1 {u}", { u: t(packUnit) }), sub: `${upp} × ${t(baseUnit)}` });
  const problems = rows.filter((r) => r.status === "low" || r.status === "loss");
  const showBulk = bulkSaving !== null && upp > 1 && Number.isFinite(bulkSaving) && rows[0].price > 0;
  const hasNotes = showBulk || problems.length > 0 || vatBp > 0;

  return (
    <div className="stack tight">
      <div className="price-check" role="table">
        <div className="pc-head" role="columnheader">{t("Sold as")}</div>
        <div className="pc-head num-cell" role="columnheader">{t("Sell price (ETB)")}</div>
        <div className="pc-head num-cell" role="columnheader">{t("You make")}</div>
        <div className="pc-head num-cell" role="columnheader">{t("Margin")}</div>
        {rows.map((r) => {
          const l = label(r);
          const now = r.key === "unit" ? current?.unit : current?.pack;
          return [
            <div key={`${r.key}-l`} className="pc-label">
              <strong>{l.main}</strong>
              {l.sub && <small>{l.sub}</small>}
            </div>,
            <div key={`${r.key}-p`} className="num-cell">
              {editing ? (
                <>
                  <Input className="sm num pc-input" inputMode="decimal" aria-label={`${t("Sell price (ETB)")} · ${l.main}`}
                    value={draft[r.key]}
                    placeholder={r.key === "pack" && Number.isFinite(rows[0].price) ? birr(rows[0].price * upp) : ""}
                    onChange={(e) => onDraft({ ...draft, [r.key]: e.target.value })} />
                  {now !== undefined && r.changed && Number.isFinite(r.price) && <small className="pc-sub">{t("was {p}", { p: birr(now) })}</small>}
                </>
              ) : (
                <span>{Number.isFinite(r.price) && r.price > 0 ? birr(r.price) : "—"}</span>
              )}
            </div>,
            <div key={`${r.key}-m`} className={cx("num-cell", r.status === "loss" && "neg")}>
              {Number.isFinite(r.profit) ? birr(r.profit) : <span className="faint">—</span>}
            </div>,
            <div key={`${r.key}-g`} className="num-cell">
              <MarginTag row={r} floor={floor} strict={editing && !canOverride} />
            </div>,
          ];
        })}
      </div>

      {hasNotes && <ul className="price-notes">
        {showBulk && bulkSaving !== null && (
          bulkSaving > 0 ? (
            <li><Icon name="layers" /><span>{t("Bulk discount: 1 {pack} is {d} ETB ({p}%) cheaper than buying its {n} × {unit} one by one.", {
              pack: t(packUnit), d: birr(bulkSaving), n: upp, unit: t(baseUnit), p: ((bulkSaving * 100) / (rows[0].price * upp)).toFixed(1),
            })}</span></li>
          ) : bulkSaving === 0 ? (
            <li><Icon name="layers" /><span>{t("No bulk discount: 1 {pack} costs the same as its {n} × {unit}.", { pack: t(packUnit), n: upp, unit: t(baseUnit) })}</span></li>
          ) : (
            <li className="warn"><Icon name="warning" /><span>{t("1 {pack} costs more than its {n} × {unit} — customers will buy by the {unit} instead.", { pack: t(packUnit), n: upp, unit: t(baseUnit) })}</span></li>
          )
        )}
        {problems.map((r) => (
          <li key={r.key} className={editing && !canOverride ? "bad" : "warn"}>
            <Icon name="warning" />
            <span>
              {t("To reach the {m}% minimum, sell 1 {u} for at least {p} ETB.", { m: floor, u: t(r.key === "unit" ? baseUnit : packUnit), p: birr(r.lowest!) })}
            </span>
          </li>
        ))}
        {vatBp > 0 && <li><Icon name="percent" /><span>{t("Prices include 15% VAT. “You make” is after VAT and the buy cost.")}</span></li>}
      </ul>}
    </div>
  );
}

/** strict: a new price from staff, which the server refuses under the floor, so it is shown red, not amber. */
function MarginTag({ row, floor, strict }: { row: PriceRow; floor: number; strict: boolean }) {
  const t = useT();
  if (row.marginBp === null) return <span className="margin-tag unknown">—</span>;
  const pctText = `${(row.marginBp / 100).toFixed(1)}%`;
  if (row.status === "loss") return <span className="margin-tag bad"><Icon name="warning" />{t("Loss")} {pctText}</span>;
  if (row.status === "low") return <span className={cx("margin-tag", strict ? "bad" : "low")} title={t("Below the {m}% minimum", { m: floor })}><Icon name="warning" />{pctText}</span>;
  return <span className="margin-tag ok"><Icon name="check" />{pctText}</span>;
}
