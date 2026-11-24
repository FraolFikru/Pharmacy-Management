import { useEffect, useState } from "react";
import { cx } from "./components/ui";
import { SyncBadge } from "./components/SyncBadge";
import { useSession } from "./lib/session";
import Counter from "./pages/Counter";
import Dashboard from "./pages/Dashboard";
import Inventory from "./pages/Inventory";
import Login from "./pages/Login";
import Payroll from "./pages/Payroll";
import Settings from "./pages/Settings";
import StockIn from "./pages/StockIn";
import Tax from "./pages/Tax";

type Page = "counter" | "stock" | "inventory" | "dashboard" | "tax" | "payroll" | "settings";

const NAV: { id: Page; label: string; perm: string }[] = [
  { id: "counter", label: "Counter", perm: "pos.sell" },
  { id: "stock", label: "Stock-In", perm: "stock.receive" },
  { id: "inventory", label: "Inventory & Expiry", perm: "inventory.view" },
  { id: "dashboard", label: "Buy / Sell", perm: "finance.view" },
  { id: "tax", label: "Tax", perm: "finance.view" },
  { id: "payroll", label: "Payroll", perm: "payroll.manage" },
  { id: "settings", label: "Settings", perm: "settings.manage" },
];

function pageFromHash(): Page {
  const h = window.location.hash.replace("#/", "") as Page;
  return NAV.some((n) => n.id === h) ? h : "counter";
}

export default function App() {
  const { session, checking, ambient, logout, can } = useSession();
  const [page, setPage] = useState<Page>(pageFromHash);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (checking && !session) {
    return (
      <div className="flex min-h-full items-center justify-center text-sm text-slate-500">
        <div className="flex items-center gap-2">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-600" />
          Starting up… (the server may take a moment to wake)
        </div>
      </div>
    );
  }
  if (!session) return <Login />;

  const nav = NAV.filter((n) => can(n.perm));
  const current = nav.some((n) => n.id === page) ? page : "counter";
  const go = (p: Page) => {
    window.location.hash = `#/${p}`;
    setPage(p);
  };

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center gap-4 px-4 py-2">
          <div className="flex items-center gap-2">
            <img src="/favicon.svg" alt="" className="h-7 w-7" />
            <span className="hidden font-semibold text-slate-900 sm:inline">Pharmacy</span>
          </div>
          <nav className="flex flex-1 gap-1 overflow-x-auto">
            {nav.map((n) => (
              <button
                key={n.id}
                onClick={() => go(n.id)}
                className={cx(
                  "whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium",
                  current === n.id ? "bg-brand-50 text-brand-800" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                {n.label}
              </button>
            ))}
          </nav>
          <SyncBadge />
          <div className="flex items-center gap-2 border-l border-slate-200 pl-3">
            <div className="hidden text-right leading-tight md:block">
              <div className="text-sm font-medium text-slate-800">{session.user.full_name}</div>
              <div className="text-xs capitalize text-slate-500">{session.user.role === "staff" ? "Pharmacist / Cashier" : "Owner"}</div>
            </div>
            {!ambient && (
              <button onClick={() => void logout()} className="rounded-lg px-2 py-1.5 text-sm text-slate-500 hover:bg-slate-100">
                Log out
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-4">
        {current === "counter" && <Counter />}
        {current === "stock" && <StockIn />}
        {current === "inventory" && <Inventory />}
        {current === "dashboard" && <Dashboard />}
        {current === "tax" && <Tax />}
        {current === "payroll" && <Payroll />}
        {current === "settings" && <Settings />}
      </main>
    </div>
  );
}
