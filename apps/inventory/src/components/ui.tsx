// GENERATED from apps/shared/src/components/ui.tsx. Edit it there, then run: node apps/shared/sync.mjs
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";
import { useT } from "../lib/i18n";
import { Icon } from "./Icon";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

type BtnVariant = "default" | "primary" | "danger" | "ghost";
export function Button({
  variant = "default", size, block, icon, className, children, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "lg"; block?: boolean; icon?: string }) {
  return (
    <button
      {...props}
      className={cx("btn", variant === "primary" && "btn-primary", variant === "danger" && "btn-danger",
        variant === "ghost" && "btn-ghost", size, block && "block", className)}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function IconButton({ icon, label, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string }) {
  return (
    <button {...props} className={cx("icon-btn", className)} aria-label={label} title={label}>
      <Icon name={icon} />
    </button>
  );
}

export function Panel({ title, sub, icon, tools, children, className, flush }: {
  title?: ReactNode; sub?: ReactNode; icon?: string; tools?: ReactNode; children: ReactNode; className?: string; flush?: boolean;
}) {
  return (
    <section className={cx("panel", flush && "flush", className)}>
      {(title || tools) && (
        <div className="panel-head">
          <div>
            {title && <h2>{icon && <Icon name={icon} />}{title}</h2>}
            {sub && <p>{sub}</p>}
          </div>
          {tools && <div className="tools">{tools}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, foot, delta, icon, tone, valueTone }: {
  label: string; value: ReactNode; foot?: ReactNode; delta?: { text: string; tone: "up" | "down" | "warn" };
  icon?: string; tone?: "up" | "down" | "warn"; valueTone?: "up" | "down";
}) {
  return (
    <div className="panel stat">
      <div className="stat-head">
        <span className="stat-label">{label}</span>
        {icon && <span className={cx("stat-icon", tone)}><Icon name={icon} /></span>}
      </div>
      <div className={cx("stat-value", valueTone)}>{value}</div>
      {(foot || delta) && (
        <div className="stat-foot">
          <span>{foot}</span>
          {delta && <span className={cx("badge", delta.tone)}>{delta.text}</span>}
        </div>
      )}
    </div>
  );
}

export function Badge({ tone, icon, children, className }: { tone?: "up" | "down" | "warn" | "info" | "med" | "cos" | "push"; icon?: string; children: ReactNode; className?: string }) {
  return <span className={cx("badge", tone, className)}>{icon && <Icon name={icon} />}{children}</span>;
}

export function KindBadge({ kind }: { kind: "medicine" | "cosmetic" }) {
  const t = useT();
  return kind === "medicine" ? <Badge tone="med">{t("Medicine")}</Badge> : <Badge tone="cos">{t("Cosmetic · VAT")}</Badge>;
}

export function Status({ tone, children }: { tone: "success" | "pending" | "failed" | "neutral"; children: ReactNode }) {
  return <span className={cx("status", tone)}>{children}</span>;
}

export function Segmented<T extends string>({ value, onChange, items, className }: {
  value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode }[]; className?: string;
}) {
  return (
    <div className={cx("segmented", className)} role="tablist">
      {items.map((it) => (
        <button key={it.id} role="tab" aria-selected={value === it.id} className={cx(value === it.id && "active")} onClick={() => onChange(it.id)}>
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("field", className)}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cx("input", className)} />;
}

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select {...props} className={cx("select", className)} />;
}

export function SearchBox({ className, ...props }: ComponentProps<"input">) {
  return (
    <label className={cx("search", className)}>
      <Icon name="search" />
      <input type="search" {...props} />
    </label>
  );
}

export function Table({ head, children }: { head: { label: ReactNode; num?: boolean }[]; children: ReactNode }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>{head.map((h, i) => <th key={i} className={cx(h.num && "num")}>{h.label}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Empty({ icon = "box", title, children }: { icon?: string; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} />
      {title && <strong>{title}</strong>}
      {children && <div>{children}</div>}
    </div>
  );
}

export function Alert({ tone = "warn", icon, children, action }: {
  tone?: "warn" | "ok" | "bad" | "info"; icon?: string; children: ReactNode; action?: ReactNode;
}) {
  const ic = icon ?? (tone === "ok" ? "check" : tone === "info" ? "info" : "warning");
  return (
    <div className={cx("alert", tone !== "warn" && tone)} role={tone === "bad" ? "alert" : "status"}>
      <span><Icon name={ic} />{children}</span>
      {action}
    </div>
  );
}
