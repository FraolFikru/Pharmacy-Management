# Pharmacy & Cosmetics Retail Manager

Counter, stock, expiry and money management for a **2–3 person Ethiopian pharmacy + cosmetics shop**
(1 owner, 1–2 pharmacists/cashiers). Built on the same ideas as SEER: one shared relational schema
(PostgreSQL + a generated SQLite export), a central `services.py` layer that owns every state change
and its cross-module side effects, role-based access, and Cash / Telebirr / CBE Birr payments.

The counter keeps selling when the internet drops. Sales and stock changes queue on the device and
sync automatically when the connection comes back.

```
db/
  postgres/001_schema.sql      source-of-truth schema
  sqlite/001_schema.sql        generated export (python db/tools/export_sqlite.py)
  seeds/010_reference.sql      settings, suppliers, 30-product catalog
  seeds/020_demo.sql           ~11 weeks of demo activity (generated, relative dates)
  tools/                       export + demo generator
api/
  pharmacy_api/
    services.py                ALL writes + hook bus (sale → stock → alerts → finance)
    reports.py                 read-only views: catalog, inventory, push queue, charts, tax
    money.py                   santim maths, VAT, PAYE + pension
    auth.py                    username/PIN login, sessions, role → permission map
    db.py                      one SQL dialect for SQLite and Postgres
    routes.py                  thin HTTP layer
  tests/test_flows.py          flow tests
apps/web/                      React + TypeScript web app in the SEER design system
api/pharmacy_api/webapp/       the built web app, served by the API (rebuild: npm run ship)
```

## Quick start (shop PC, SQLite)

```bash
cd api
pip install -r requirements-dev.txt
python -m pharmacy_api init-db --seed demo     # or --seed reference for a clean start
python -m pharmacy_api serve                   # http://localhost:8000/api

cd ../apps/web
npm install
npm run dev                                    # http://localhost:5173 (proxies /api)
```

Demo logins: **selam / 1234** (owner) · **dawit / 2468** and **hana / 1357** (staff).

For a real install, start from `--seed reference`, then create the owner:

```bash
python -m pharmacy_api create-user selam "Selam Tesfaye" owner 482913
```

**One program, one URL:** the API serves the built web app from `api/pharmacy_api/webapp`, so the
shop runs one process and other devices open `http://<shop-pc-ip>:8000` (or the Render URL). After
changing the frontend, run `npm run ship` in `apps/web` to rebuild that folder, then commit it.

**Cloud:** set `DATABASE_URL=postgresql://…` (Neon / Render Postgres). `render.yaml` is included.
`init-db` is safe to run on every deploy because it never re-seeds a database that already has data.

## Three apps: Counter, Inventory, Owner

Like SEER's owner / cashier / manager apps, the web code builds into **three separate apps**, each
with its own job and its own URL. They share one API and one database, so a sale at the Counter
shows up in Inventory and the Owner report right away.

| app | folder | who uses it | pages |
|---|---|---|---|
| **Counter** | `apps/counter` | pharmacist / cashier | Counter (sell, today's sales) |
| **Inventory** | `apps/inventory` | pharmacist / owner | Inventory & Expiry (push-to-sell, low / missing, slow movers), Stock-In |
| **Owner** | `apps/owner` | owner | Buy / Sell, Tax, Payroll, Settings |

Each app has Help & support, and an **Other apps** section in the sidebar that links to the other
two. The screens themselves live once in `apps/web/src`; each app folder only says which app to
build, so a fix lands in all three. `apps/web` on its own still builds the all-in-one app with every
page, and `npm run ship` there puts that one inside the API for the shop PC.

**Deploying on Vercel: one project per app folder, nothing to override.** Import the repo, set
**Root Directory** to `apps/counter` (or `apps/inventory`, `apps/owner`) and press Deploy. Each folder
has its own `vercel.json` with the install, build and output settings, and the apps talk to the cloud
API (`https://pharmacy-management-0dwy.onrender.com`) by default.

**Then link the three apps together.** Open the Owner app → **Settings → App addresses**, paste the
three Vercel addresses and press Save. Every app then shows **Other apps** links to the other two,
and the Counter's "nothing in stock" notice links straight to Stock-In. The addresses are kept in the
database with the rest of the settings, so this is done once and needs no redeploy.

Optional environment variables (a build-time fallback for the same thing):

- `VITE_COUNTER_URL`, `VITE_INVENTORY_URL`, `VITE_OWNER_URL` — Settings wins over these.
- `VITE_API_URL` to point an app at a different API.

Vite bakes those in at build time, so **redeploy after changing them**. The API already allows any
origin (`CORS_ORIGIN=*`). Local dev: `cd apps/counter && npm run dev` (with the API on :8000).

**A fresh database has the product list but no stock**, so the Counter shows every product as "Out of
stock" and says so. Receive a delivery in **Inventory → Stock-In** and the Counter can sell right away.

## Look & feel: SEER

The web app is the pharmacy edition of SEER and uses the same design system as the restaurant apps
(`FraolFikru/Management`, `apps/owner`, `apps/cashier`, `apps/manager`): true-dark surfaces with a light
theme, the SEER roots logo, a left sidebar (Main menu / Owner / Support), a sticky top bar with the
EN / አማ / OM language switch and the theme switch, stat cards with change pills, the Revenue-vs-Expenses
line chart, the Payment Methods card, the cashier's tile grid and order panel, and the manager's
low-stock cards. Styles live in `apps/web/src/seer.css` (same tokens as SEER's `style.css`).

**Languages:** English, Amharic and Afaan Oromoo. Phrases shared with SEER reuse SEER's own wording
(`apps/web/src/lib/locales.ts`); a phrase with no translation falls back to English.

## How it works

### Money, units, VAT
- All money is **integer santim** (100 = 1 ETB) end to end. There are no floats anywhere.
- Stock is held in the **smallest sellable unit**. Panadol is `1 box = 10 strips`. The counter sells
  by strip or by box (the box price can be cheaper), and stock-in can be entered in boxes or strips.
- **Medicines are VAT-exempt. Cosmetics and personal care carry 15 % VAT**, and shelf prices
  include it (VAT = price × 15/115). This is the `prices_include_vat` setting.

### Counter (FEFO)
Each line is allocated **first-expiry-first-out** across batches, and **expired batches are never
sold**. A line that spans two batches is stored as two `sale_items` rows, so cost of goods and push
discounts stay exact per batch. Payment is Cash, Telebirr, CBE Birr, or a split (the parts must add
up to the total).

### Expiry & Push-to-Sell
Every product has its own **alert window in days**, editable from the Expiry tab. For example,
Panadol moves fast so it gets 60 days, while a slow inhaler gets 120. Batches inside their window
form the **Push queue, ranked by cash at risk** (`qty_remaining × buy_price`). Staff can switch a
batch to "push", which shows a badge at the counter, and give a quick discount of up to 20 % (the
owner can go higher). The discount is applied only to units drawn from that batch.

### Inventory views
**In stock**, **Low / Missing** (at or below reorder level, with a copyable supplier order list and a
CSV download), **Slow movers** (nothing sold in 60 days), and **Expired** (take off the shelf).

### Roles
| | staff (pharmacist / cashier) | owner |
|---|---|---|
| Counter, Stock-In, Inventory, Push | ✓ | ✓ |
| Void a sale (sales are never deleted) | — | ✓ |
| Price override / manual discount at the counter | — | ✓ |
| Set a sell price below the minimum margin (10 %) | — | ✓ |
| Buy/Sell charts, Tax, Payroll, Settings, Users | — | ✓ |

Routes check **permissions**, not role names (`auth.PERMISSIONS`). Adding a role is a one-line change.
If a supplier raises their price but staff doesn't change the shelf price, the goods are still
received and the owner gets a "margin low" alert.

### Cross-module hooks (`services.py`)
| event | side effects (same transaction) |
|---|---|
| `sale.completed` | low-stock alert, clear push on emptied batches, stock-shortfall alert |
| `sale.voided` | stock returned to its batch, stale alerts resolved |
| `stock.received` | low-stock alerts resolved when stock is covered |
| `payroll.paid` | expense rows: gross salary + 11 % employer pension (feeds the Buy chart) |

### Offline sync
- The web app writes every change to an **IndexedDB outbox** first, with a client UUID, then flushes
  to `POST /api/sync`. The **product catalog is cached**, so search, pricing and FEFO all work with no
  connection. Queued sales are deducted from the cached stock.
- The server replays ops **idempotently**. A UUID it has already seen returns the stored result as
  `duplicate`. Business errors are recorded as `rejected` so the device stops retrying, and the badge
  shows the reason. Each op commits on its own, so one bad op never blocks the queue.
- If an offline sale used stock the server has no record of, the sale is **kept** (the money is real)
  and flagged `stock_short` with a recount alert. If an offline split payment no longer matches a
  changed price, the difference goes on the first payment and is audited.
- The header badge shows `Online` / `Offline · N queued`. A heartbeat checks `/api/health`, because
  `navigator.onLine` reports online on Wi-Fi routers that have no upstream internet.
- You must log in once while online. After that, the session works offline for the day (14 h).

### Payroll (Ethiopia)
PAYE follows **Income Tax (Amendment) Proclamation No. 1395/2025**, monthly:
0–2,000 exempt · 2,001–4,000 15 % · 4,001–7,000 20 % · 7,001–10,000 25 % · 10,001–14,000 30 % ·
over 14,000 35 %. It is computed on gross salary. Pension is 7 % employee + 11 % employer.
**Mark paid** posts the expense.

### Tax view
Monthly: VAT-exempt medicine sales, 15 % cosmetic sales (gross / net / output VAT), payment-channel
totals (split payments counted per channel), and payroll withholding. It's a working summary for the
accountant. Input VAT on purchases is not deducted.

## Tests

```bash
cd api && python -m pytest -q
```
17 flow tests cover: sale → FEFO batch deduction → tax and finance update, box/strip and inclusive VAT,
split payments, push ranking and counter discount, sync idempotency and rejection, offline shortfall,
role limits, the margin floor, payroll → expenses → Buy chart, PAYE brackets, login lockout, demo seed
loading, and the SQLite export being current.

## Schema changes
Edit `db/postgres/001_schema.sql`, then run `python db/tools/export_sqlite.py`. Run
`python db/tools/gen_demo_seed.py` to rebuild the demo data. The demo is generated by driving the
real services with a simulated clock, so its totals are always consistent. Write SQL with `?`
placeholders and no engine-specific functions (see `db.py`).
