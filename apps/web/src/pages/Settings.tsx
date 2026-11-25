import { useEffect, useState } from "react";
import { Alert, Badge, Button, Input, Panel, Segmented, Select, Table } from "../components/ui";
import { api } from "../lib/api";
import { LANGS, setLang, setTheme, usePrefs, useT } from "../lib/i18n";
import { useApi, useSync } from "../lib/session";
import type { Lang, Theme } from "../lib/i18n";

interface UserRow { id: number; username: string; full_name: string; role: "owner" | "staff"; active: boolean | number }

const FIELDS: { key: string; label: string; hint: string; bp?: boolean }[] = [
  { key: "shop_name", label: "Shop name", hint: "Shown under the SEER logo and on order lists" },
  { key: "min_margin_bp", label: "Minimum margin staff may set (%)", hint: "Below this, only the owner can set the price", bp: true },
  { key: "max_staff_push_discount_bp", label: "Max push discount for staff (%)", hint: "The owner can go higher", bp: true },
  { key: "slow_mover_days", label: "Slow mover after (days unsold)", hint: "Default 60" },
  { key: "default_alert_window_days", label: "Default expiry alert window (days)", hint: "Change it per product on the Expiry tab" },
];

const URL_FIELDS: { key: string; label: string }[] = [
  { key: "app_url_counter", label: "Counter app address" },
  { key: "app_url_inventory", label: "Inventory app address" },
  { key: "app_url_owner", label: "Owner app address" },
];

export default function Settings() {
  const t = useT();
  const prefs = usePrefs();
  const { online } = useSync();
  const settings = useApi<{ settings: Record<string, string> }>(online ? "/settings" : null);
  const users = useApi<{ users: UserRow[] }>(online ? "/users" : null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [nu, setNu] = useState({ username: "", full_name: "", role: "staff", pin: "" });

  useEffect(() => {
    if (!settings.data) return;
    const s = settings.data.settings;
    setForm({
      ...Object.fromEntries(FIELDS.map((f) => [f.key, f.bp ? String(Number(s[f.key]) / 100) : s[f.key]])),
      ...Object.fromEntries(URL_FIELDS.map((f) => [f.key, s[f.key] ?? ""])),
    });
  }, [settings.data]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); setMsg({ tone: "ok", text: ok }); users.reload(); settings.reload(); }
    catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); }
  };

  return (
    <div className="stack">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <div className="page-grid">
        <Panel title={t("Appearance")} icon="sun">
          <div className="setting-row">
            <div className="setting-text"><strong>{t("Language")}</strong><small>{t("English, Amharic or Afaan Oromoo — the same choice as the other SEER apps.")}</small></div>
            <Segmented value={prefs.lang} onChange={(v: Lang) => setLang(v)} items={LANGS.map((l) => ({ id: l.code, label: l.name }))} />
          </div>
          <div className="setting-row">
            <div className="setting-text"><strong>{t("Theme")}</strong><small>{t("Dark is easier on the eyes at the counter at night.")}</small></div>
            <Segmented value={prefs.theme} onChange={(v: Theme) => setTheme(v)} items={[{ id: "dark", label: t("Dark") }, { id: "light", label: t("Light") }]} />
          </div>
        </Panel>

        <Panel title={t("Shop rules")} icon="settings" tools={
          <Button variant="primary" size="sm" icon="check" disabled={!online} onClick={() => void run(() => api("/settings", {
            method: "PATCH",
            body: Object.fromEntries(FIELDS.map((f) => [f.key, f.bp ? String(Math.round(Number(form[f.key]) * 100)) : form[f.key]])),
          }), t("Settings saved."))}>{t("Save")}</Button>
        }>
          {!online ? <p className="muted">{t("Shop rules need a connection.")}</p> : FIELDS.map((f) => (
            <div key={f.key} className="setting-row">
              <div className="setting-text"><strong>{t(f.label)}</strong><small>{t(f.hint)}</small></div>
              <Input className={f.key === "shop_name" ? undefined : "num"} value={form[f.key] ?? ""} onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
            </div>
          ))}
        </Panel>
      </div>

      <Panel title={t("App addresses")} icon="arrow-up-right"
        sub={t("Paste each app's web address. Every app then shows links to the other two — no rebuild needed.")}
        tools={
          <Button variant="primary" size="sm" icon="check" disabled={!online} onClick={() => void run(() => api("/settings", {
            method: "PATCH",
            body: Object.fromEntries(URL_FIELDS.map((f) => [f.key, (form[f.key] ?? "").trim()])),
          }), t("App addresses saved. Reload the other apps to see the links."))}>{t("Save")}</Button>
        }>
        {!online ? <p className="muted">{t("App addresses need a connection.")}</p> : URL_FIELDS.map((f) => (
          <div key={f.key} className="setting-row">
            <div className="setting-text"><strong>{t(f.label)}</strong><small>https://…vercel.app</small></div>
            <Input value={form[f.key] ?? ""} placeholder="https://" inputMode="url"
              onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
          </div>
        ))}
      </Panel>

      {online && (
        <Panel title={t("Team logins")} icon="users" sub={t("Used when login is turned on (REQUIRE_LOGIN=1 on the server).")}>
          <Table head={[{ label: t("Name") }, { label: t("Username") }, { label: t("Role") }, { label: "" }]}>
            {(users.data?.users ?? []).map((u) => (
              <tr key={u.id}>
                <td className="cell-title">{u.full_name}</td>
                <td className="mono">{u.username}</td>
                <td>
                  <Badge tone={u.role === "owner" ? "push" : undefined}>{u.role === "owner" ? t("Owner") : t("Pharmacist / Cashier")}</Badge>
                  {!u.active && <Badge tone="down" className="ml">{t("Disabled")}</Badge>}
                </td>
                <td style={{ textAlign: "right" }}>
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <Button size="sm" variant="ghost" icon="pencil" onClick={() => {
                      const pin = window.prompt(t("New PIN for {name} (4–8 digits)", { name: u.full_name }));
                      if (pin) void run(() => api(`/users/${u.id}`, { method: "PATCH", body: { pin } }), t("PIN changed."));
                    }}>{t("Reset PIN")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void run(() => api(`/users/${u.id}`, { method: "PATCH", body: { active: !u.active } }), u.active ? t("Login disabled.") : t("Login enabled."))}>
                      {u.active ? t("Disable") : t("Enable")}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
          <div className="form-grid" style={{ marginTop: 16, alignItems: "end" }}>
            <Input placeholder={t("Full name")} value={nu.full_name} onChange={(e) => setNu({ ...nu, full_name: e.target.value })} />
            <Input placeholder={t("Username")} autoCapitalize="none" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} />
            <Select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>
              <option value="staff">{t("Pharmacist / Cashier")}</option>
              <option value="owner">{t("Owner")}</option>
            </Select>
            <Input className="num" placeholder="PIN" inputMode="numeric" value={nu.pin} onChange={(e) => setNu({ ...nu, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
            <Button icon="plus" disabled={!nu.username || nu.pin.length < 4} onClick={() => void run(async () => {
              await api("/users", { body: nu });
              setNu({ username: "", full_name: "", role: "staff", pin: "" });
            }, t("Login created."))}>{t("Add")}</Button>
          </div>
        </Panel>
      )}
    </div>
  );
}
