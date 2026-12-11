// GENERATED from apps/shared/src/pages/Help.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { Icon } from "../components/Icon";
import { Panel } from "../components/ui";
import { useT } from "../lib/i18n";

const STEPS: { icon: string; title: string; body: string }[] = [
  { icon: "cart", title: "Sell at the Counter", body: "Tap a product or scan its barcode. Medicines sell by strip or box; the counter always takes the batch that expires first and never sells expired stock. Choose Cash, Telebirr, CBE Birr or Split, then Charge." },
  { icon: "cloud-off", title: "Needs the internet", body: "Every sale and delivery goes straight to the server, and the screens update by themselves every 30 seconds. The pill at the top shows Online or Offline; if it says Offline, nothing can be saved until the connection is back." },
  { icon: "truck", title: "Receive a delivery", body: "On Stock-In, pick the supplier, then add each item with its batch number, expiry date, quantity and buy price. New products can be added right there." },
  { icon: "tag", title: "Push what is about to expire", body: "Inventory → Expiry & Push lists batches inside their alert window, biggest money at risk first. Switch Push on and pick a small discount so the counter sells it first." },
  { icon: "box", title: "Order before you run out", body: "Low / Missing shows everything at or below its reorder level, with an order list you can copy into Telegram or SMS for your supplier." },
  { icon: "bars", title: "Check the money (owner)", body: "Buy / Sell compares sales with purchases and payroll. Tax splits VAT-exempt medicines from 15% VAT cosmetics, and Payroll works out PAYE and pension." },
];

export default function Help() {
  const t = useT();
  return (
    <div className="stack">
      <Panel>
        <div className="row">
          <span className="stat-icon" style={{ marginLeft: 0 }}><Icon name="help" /></span>
          <div>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 500 }}>{t("How SEER Pharmacy works")}</h2>
            <p className="page-intro">{t("Six things to know for the counter, stock and the money.")}</p>
          </div>
        </div>
      </Panel>
      <ol className="help-grid">
        {STEPS.map((s, i) => (
          <li key={s.title} className="panel help-step">
            <div className="help-step-head">
              <span className="stat-icon" style={{ marginLeft: 0 }}><Icon name={s.icon} /></span>
              <span className="step-num">{i + 1}</span>
            </div>
            <h3>{t(s.title)}</h3>
            <p>{t(s.body)}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
