import { useEffect, useMemo, useState } from "react";
import { APPS, CURRENT_APP, hasPage } from "./apps";
import type { Page } from "./apps";
import { Icon } from "./components/Icon";
import { SyncPill } from "./components/SyncBadge";
import { TempReminder } from "./components/TempReminder";
import { Alert, cx } from "./components/ui";
import { api, localDateTime, shopToday } from "./lib/api";
import { LANGS, setLang, setTheme, usePrefs, useT } from "./lib/i18n";
import { sellableUnits } from "./lib/pricing";
import { useSession, useSync } from "./lib/session";
import Help from "./pages/Help";
import Inventory from "./pages/Inventory";
import Login from "./pages/Login";
import StockIn from "./pages/StockIn";
import Temperature from "./pages/Temperature";

const ALL_NAV: { id: Page; label: string; icon: string; perm: string; group: "main" | "owner" | "support" }[] = [
  { id: "counter", label: "Counter", icon: "cart", perm: "pos.sell", group: "main" },
  { id: "stock", label: "Stock-In", icon: "truck", perm: "stock.receive", group: "main" },
  { id: "inventory", label: "Inventory & Expiry", icon: "box", perm: "inventory.view", group: "main" },
  { id: "temperature", label: "Temperature log", icon: "thermometer", perm: "inventory.view", group: "main" },
  { id: "dashboard", label: "Buy / Sell", icon: "bars", perm: "finance.view", group: "owner" },
  { id: "transactions", label: "Transactions", icon: "receipt", perm: "finance.view", group: "owner" },
  { id: "expenses", label: "Expenses", icon: "wallet", perm: "expense.manage", group: "owner" },
  { id: "tax", label: "Tax", icon: "percent", perm: "finance.view", group: "owner" },
  { id: "payroll", label: "Payroll", icon: "users", perm: "payroll.manage", group: "owner" },
  { id: "settings", label: "Settings", icon: "settings", perm: "settings.manage", group: "owner" },
  { id: "help", label: "Help & support", icon: "help", perm: "pos.sell", group: "support" },
];

// Only the pages that belong to this app (all of them in the all-in-one build).
// Listed in the app's own order, so the page it opens on comes first.
const NAV = ALL_NAV.filter((n) => hasPage(n.id)).sort((a, b) =>
  CURRENT_APP ? APPS[CURRENT_APP].pages.indexOf(a.id) - APPS[CURRENT_APP].pages.indexOf(b.id) : 0);
const HOME: Page = CURRENT_APP ? APPS[CURRENT_APP].pages[0] : "counter";
const APP_NAME = CURRENT_APP ? APPS[CURRENT_APP].name : null;

const TITLES: Record<Page, string> = {
  counter: "Counter", stock: "Stock-In", inventory: "Inventory & Expiry", temperature: "Temperature log", dashboard: "Buy / Sell",
  transactions: "Transactions", expenses: "Expenses", tax: "Tax", payroll: "Payroll", settings: "Settings", help: "Help & support",
};

function pageFromHash(): Page {
  const h = window.location.hash.replace("#/", "") as Page;
  return NAV.some((n) => n.id === h) ? h : HOME;
}

const SHOP_KEY = "pm.shop";

export default function App() {
  const { session, checking, logout, can } = useSession();
  const { catalog, online, lastSync } = useSync();
  const prefs = usePrefs();
  const t = useT();
  const [page, setPage] = useState<Page>(pageFromHash);
  const [navOpen, setNavOpen] = useState(false);
  const [shop, setShop] = useState(() => localStorage.getItem(SHOP_KEY) ?? "");


  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.body.classList.toggle("nav-open", navOpen);
  }, [navOpen]);

  useEffect(() => {
    if (!session || !online) return;
    api<{ settings: Record<string, string> }>("/settings")
      .then((d) => {
        setShop(d.settings.shop_name);
        try { localStorage.setItem(SHOP_KEY, d.settings.shop_name); } catch { /* ignore */ }
      })
      .catch(() => undefined);
  }, [session, online]);

  // Low / missing count for the sidebar badge.
  const lowCount = useMemo(() => {
    if (!catalog) return 0;
    const today = catalog.today > shopToday() ? catalog.today : shopToday();
    return catalog.products.filter((p) => p.reorder_level > 0 && sellableUnits(p, today) <= p.reorder_level).length;
  }, [catalog]);

  useEffect(() => {
    document.title = APP_NAME ? `SEER · ${t(APP_NAME)}` : `SEER · ${t("Pharmacy")}`;
  }, [prefs.lang, t]);

  if (checking) {
    return <div className="center-note"><span><span className="spinner" />{t("Starting up… (the server may take a moment to wake)")}</span></div>;
  }
  if (!session) return <Login note="For stock and expiry: pharmacist or owner." />;
  if (CURRENT_APP && session.user.apps && !session.user.apps.includes(CURRENT_APP)) {
    return (
      <div className="center-note">
        <span className="stack tight" style={{ alignItems: "center", textAlign: "center" }}>
          <span>{t("Your login is not set up for the {app} app. Ask the owner to add it in Settings → Team logins.", { app: t(APPS[CURRENT_APP].name) })}</span>
          <button className="btn" onClick={() => void logout()}>{t("Sign out")}</button>
        </span>
      </div>
    );
  }

  const nav = NAV.filter((n) => can(n.perm));
  const work = nav.filter((n) => n.id !== "help");
  const current = nav.some((n) => n.id === page) ? page : (work[0]?.id ?? "help");
  const go = (p: Page) => {
    window.location.hash = `#/${p}`;
    setPage(p);
    setNavOpen(false);
    window.scrollTo({ top: 0 });
  };
  const initials = session.user.full_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const group = (g: "main" | "owner" | "support") => nav.filter((n) => n.group === g);

  const NavList = ({ items }: { items: typeof NAV }) => (
    <nav className="nav">
      {items.map((n) => (
        <a key={n.id} className={cx(current === n.id && "active")} onClick={() => go(n.id)} role="link" tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && go(n.id)} aria-current={current === n.id ? "page" : undefined}>
          <Icon name={n.icon} />
          {t(n.label)}
          {n.id === "inventory" && lowCount > 0 && <span className="count warn">{lowCount}</span>}
        </a>
      ))}
    </nav>
  );

  return (
    <div className="layout">
      <aside className="sidebar" aria-label={t("Main menu")}>
        <div className="brand">
          <img className="brand-logo" src="/logo-light.png" alt="" />
          <img className="brand-logo dark-only" src="/logo-dark.png" alt="" />
          <span className="brand-text">
            <strong>SEER</strong>
            <small>{APP_NAME ? `${t(APP_NAME)}${shop ? ` · ${shop}` : ""}` : shop || t("Pharmacy")}</small>
          </span>
        </div>

        <div className="profile">
          <span className="avatar">{initials}</span>
          <span className="profile-text">
            <strong>{session.user.full_name}</strong>
            <small>{session.user.role === "owner" ? t("Owner") : t("Pharmacist / Cashier")}</small>
          </span>
        </div>

        {group("main").length > 0 && (
          <>
            <p className="nav-heading">{t("Main menu")}</p>
            <NavList items={group("main")} />
          </>
        )}
        {group("owner").length > 0 && (
          <>
            <p className="nav-heading">{t("Owner")}</p>
            <NavList items={group("owner")} />
          </>
        )}


        <div className="sidebar-bottom">
          <p className="nav-heading">{t("Support")}</p>
          <NavList items={group("support")} />
          <nav className="nav">
            <a onClick={() => void logout()} role="button" tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && void logout()}><Icon name="logout" />{t("Sign out")}</a>
          </nav>
        </div>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} />

      <main className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" aria-label={t("Menu")} onClick={() => setNavOpen((o) => !o)}><Icon name="menu" /></button>
          <h1>{t(TITLES[current])}</h1>
          <div className="topbar-right">
            <SyncPill />
            <div className="seg-toggle" role="group" aria-label={t("Language")}>
              {LANGS.map((l) => (
                <button key={l.code} className={cx(prefs.lang === l.code && "active")} onClick={() => setLang(l.code)} title={l.name} aria-pressed={prefs.lang === l.code}>
                  {l.short}
                </button>
              ))}
            </div>
            <div className="seg-toggle theme-toggle" role="group" aria-label={t("Theme")}>
              <button className={cx(prefs.theme === "dark" && "active")} onClick={() => setTheme("dark")} aria-label={t("Dark")} title={t("Dark")}><Icon name="moon" /></button>
              <button className={cx(prefs.theme === "light" && "active")} onClick={() => setTheme("light")} aria-label={t("Light")} title={t("Light")}><Icon name="sun" /></button>
            </div>
          </div>
        </header>

        {!online && (
          <Alert tone="warn">{lastSync
            ? t("No internet connection. Showing the products and stock from {time}. Nothing can be saved until the connection is back.", { time: localDateTime(lastSync) })
            : t("No internet connection. Nothing can be saved until the connection is back.")}</Alert>
        )}

        {current !== "temperature" && <TempReminder logHref="#/temperature" />}
        {work.length === 0 && (
          <div className="center-note"><span>{t("This app is for the owner. Sign in with the owner's account to use it.")}</span></div>
        )}
        {current === "stock" && <StockIn />}
        {current === "inventory" && <Inventory />}
        {current === "temperature" && <Temperature />}
        {current === "help" && <Help />}
      </main>
    </div>
  );
}
