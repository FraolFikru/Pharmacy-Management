import { useEffect, useState } from "react";
import { Badge, Button, Card, Field, Input, Notice, Select, Table } from "../components/ui";
import { api } from "../lib/api";
import { useApi, useSync } from "../lib/session";

interface UserRow { id: number; username: string; full_name: string; role: "owner" | "staff"; active: boolean | number }

const FIELDS: { key: string; label: string; hint: string; bp?: boolean }[] = [
  { key: "shop_name", label: "Shop name", hint: "Printed on order lists" },
  { key: "min_margin_bp", label: "Minimum margin staff may set (%)", hint: "Below this, only the owner can set the price", bp: true },
  { key: "max_staff_push_discount_bp", label: "Max push discount for staff (%)", hint: "Owner can go higher", bp: true },
  { key: "slow_mover_days", label: "Slow mover after (days unsold)", hint: "Default 60" },
  { key: "default_alert_window_days", label: "Default expiry alert window (days)", hint: "Per product it can be changed on the Expiry tab" },
];

export default function Settings() {
  const { online } = useSync();
  const settings = useApi<{ settings: Record<string, string> }>(online ? "/settings" : null);
  const users = useApi<{ users: UserRow[] }>(online ? "/users" : null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: "green" | "red"; text: string } | null>(null);
  const [nu, setNu] = useState({ username: "", full_name: "", role: "staff", pin: "" });

  useEffect(() => {
    if (!settings.data) return;
    const s = settings.data.settings;
    setForm(Object.fromEntries(FIELDS.map((f) => [f.key, f.bp ? String(Number(s[f.key]) / 100) : s[f.key]])));
  }, [settings.data]);

  if (!online) return <Notice>Settings need a connection.</Notice>;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); setMsg({ tone: "green", text: ok }); users.reload(); settings.reload(); }
    catch (e) { setMsg({ tone: "red", text: (e as Error).message }); }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <h1 className="text-lg font-semibold">Settings</h1>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Card title="Shop rules">
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint}>
              <Input value={form[f.key] ?? ""} onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
            </Field>
          ))}
        </div>
        <div className="border-t border-slate-100 px-4 py-3 text-right">
          <Button onClick={() => void run(() => api("/settings", {
            method: "PATCH",
            body: Object.fromEntries(FIELDS.map((f) => [f.key, f.bp ? String(Math.round(Number(form[f.key]) * 100)) : form[f.key]])),
          }), "Settings saved.")}>Save</Button>
        </div>
      </Card>
      <Card title="Team logins">
        <Table head={["Name", "Username", "Role", "", ""]}>
          {(users.data?.users ?? []).map((u) => (
            <tr key={u.id}>
              <td className="px-4 py-2 font-medium">{u.full_name}</td>
              <td className="px-4 py-2">{u.username}</td>
              <td className="px-4 py-2"><Badge tone={u.role === "owner" ? "violet" : "slate"}>{u.role === "owner" ? "Owner" : "Pharmacist / Cashier"}</Badge>{!u.active && <Badge tone="red" className="ml-1">disabled</Badge>}</td>
              <td className="px-4 py-2">
                <Button size="sm" variant="ghost" onClick={() => {
                  const pin = window.prompt(`New PIN for ${u.full_name} (4–8 digits)`);
                  if (pin) void run(() => api(`/users/${u.id}`, { method: "PATCH", body: { pin } }), "PIN changed.");
                }}>Reset PIN</Button>
              </td>
              <td className="px-4 py-2">
                <Button size="sm" variant="ghost" onClick={() => void run(() => api(`/users/${u.id}`, { method: "PATCH", body: { active: !u.active } }), u.active ? "Login disabled." : "Login enabled.")}>
                  {u.active ? "Disable" : "Enable"}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
        <div className="grid gap-2 border-t border-slate-100 p-4 sm:grid-cols-[1fr_1fr_140px_110px_auto]">
          <Input placeholder="Full name" value={nu.full_name} onChange={(e) => setNu({ ...nu, full_name: e.target.value })} />
          <Input placeholder="Username" autoCapitalize="none" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} />
          <Select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>
            <option value="staff">Staff</option>
            <option value="owner">Owner</option>
          </Select>
          <Input placeholder="PIN" inputMode="numeric" value={nu.pin} onChange={(e) => setNu({ ...nu, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
          <Button disabled={!nu.username || nu.pin.length < 4} onClick={() => void run(async () => {
            await api("/users", { body: nu });
            setNu({ username: "", full_name: "", role: "staff", pin: "" });
          }, "Login created.")}>Add</Button>
        </div>
      </Card>
    </div>
  );
}
