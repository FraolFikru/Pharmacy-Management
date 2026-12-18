# Pharmacy & Cosmetics Retail Manager

Counter, stock, expiry and money management for a **2–3 person Ethiopian pharmacy + cosmetics shop**
(1 owner, 1–2 pharmacists/cashiers). Built on the same ideas as SEER: one shared relational schema
(PostgreSQL + a generated SQLite export), a central `services.py` layer that owns every state change
and its cross-module side effects, role-based access, and Cash / Telebirr / CBE Birr payments.

**Stack:** React + TypeScript (Vite) for the three apps, FastAPI (Python) for the API, PostgreSQL
(Neon) for the data. SQLite works too, for tests and a laptop demo.

Like SEER, everyone signs in with a username and a password or PIN, every change goes straight to the server, and
each app reloads its data every 30 seconds, so the three apps stay in step.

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
    auth.py                    username + password/PIN login, sessions, role → permission map
    db.py                      one SQL dialect for SQLite and Postgres
    main.py                    FastAPI app: CORS, error format, routers (like SEER's api/eirsha_api/main.py)
    routes/                    one router per area; shared Depends() in routes/__init__.py
    bootstrap.py               startup: schema check, owner from OWNER_USERNAME / OWNER_PASSWORD
  tests/test_flows.py          flow tests (FastAPI TestClient)
apps/counter/                  Counter app (Vite + React + TypeScript, SEER design system)
apps/inventory/                Inventory app
apps/owner/                    Owner app
```

## Quick start (shop PC, SQLite)

```bash
cd api
pip install -r requirements-dev.txt
python -m pharmacy_api init-db --seed demo     # or --seed reference for a clean start
python -m pharmacy_api serve                   # uvicorn on http://localhost:8000/api (docs at /docs)

cd ../apps/counter                             # or apps/inventory, apps/owner
npm install
npm run dev                                    # http://localhost:5173 (proxies /api)
```

Demo logins: **selam / 1234** (owner) · **dawit / 2468** and **hana / 1357** (staff).

For a real install, start from `--seed reference`, then create the owner:

```bash
python -m pharmacy_api create-user selam "Selam Tesfaye" owner 482913
```

**Cloud:** set `DATABASE_URL=postgresql://…` (Neon / Render Postgres). `render.yaml` is included.
`init-db` is safe to run on every deploy because it never re-seeds a database that already has data.

**Owner login on the cloud:** set `OWNER_USERNAME` and `OWNER_PASSWORD` (6+ characters) on the Render
service — or `OWNER_PIN` (4–8 digits) if you prefer a PIN. On every start the API makes sure that user
exists as an active owner with that password, so it is also how the owner gets back in after
forgetting it: change the value and redeploy. Add the pharmacists from the Owner app (Settings → Team
logins).

**Passwords or PINs:** every login has one secret, which can be a password (6–72 characters, anything)
or a PIN (4–8 digits). The sign-in screen has one "Password or PIN" field for both.

## Three apps: Counter, Inventory, Owner

Set up like SEER's restaurant apps: **each app is its own standalone Vite project** in its own folder,
with its own `src`, `package.json` and only its own screens. They share one API and one database, so a
sale at the Counter shows up in Inventory and the Owner report right away.

| folder | who uses it | screens |
|---|---|---|
| `apps/counter` | pharmacist / cashier | Counter (sell, today's sales), Help |
| `apps/inventory` | pharmacist / owner | Inventory & Expiry (push-to-sell, low / missing, prices, slow movers), Stock-In, Help |
| `apps/owner` | owner | Buy / Sell (Daily / Weekly / Monthly), Transactions (with Excel download), Expenses, Tax, Payroll, Settings, Help |
| `desktop` | everyone, on the shop PC | all of the above in one Windows app (see Desktop app below) |

**Shared code lives in one place: `apps/shared/src`** (design `seer.css`, translations, sign-in, live data
and the offline sales queue, money and pricing maths, the common screens). Each app is deployed on its own,
so it keeps a copy in its own `src/`; the copies start with a `GENERATED` line. Edit `apps/shared/src`,
then run `node apps/shared/sync.mjs` to update all three. `node apps/shared/sync.mjs --check` fails if a
copy was edited by hand or not updated; CI and the desktop build run it.

**Deploying on Vercel: one project per folder.** Import the repo, set **Root Directory** to
`apps/counter` (or `apps/inventory`, `apps/owner`), add the environment variable **`VITE_API_URL`** = the
pharmacy's server address (for Production and Preview), and press Deploy. Vercel detects Vite and uses
its defaults; nothing else needs overriding. For sites that serve every pharmacy, set
**`VITE_CONTROL_URL`** = SEER Control's address instead (see "Many pharmacies on one server"). There is
no built-in server: a build on Vercel with neither stops with a message saying so, and Vercel keeps
serving the last version that worked. Like SEER, each app is its own site and they stay in step through the API.

**A fresh database has the product list but no stock**, so the Counter shows every product as "Out of
stock" and says so. Receive a delivery in **Inventory → Stock-In** and the Counter can sell right away.


## Desktop app (Windows)

`desktop/` is **SEER Pharmacy for Windows**: one app with one sign-in. The owner sees all three apps
as tabs along the top (Counter, Inventory, Owner); a pharmacist / cashier sees only the apps the owner
gave them in **Owner → Settings → Team logins** (Counter, Inventory, or both). Signing out anywhere
signs out of all of them. It uses the same API and data as that pharmacy's websites.

- **Install:** download `SEER-Pharmacy-Setup-<version>.exe` from the repo's
  [Releases](https://github.com/FraolFikru/Pharmacy-Management/releases) page and run it. Windows may
  say "Windows protected your PC" because the installer is not code-signed: click **More info → Run anyway**.
- **First start on a PC:** one installer serves every pharmacy, so the first time it asks for **the
  pharmacy code** SEER gave the pharmacy (e.g. `7K2Q-9XMD`). It is looked up in SEER Control, which
  says where that pharmacy's server is; the server is checked before anything is kept. **Use a server
  address instead** is there for a pharmacy that runs its own server. (An installer made without
  `SEER_CONTROL_URL`, see Updates below, only asks for the address.) The sign-in screen then names the
  pharmacy ("Pharmacy: Abebe Pharmacy · 7K2Q-9XMD") with **Change**. Change works only while signed out
  and when no offline sales are still on the PC; another pharmacy's code clears the last one's saved
  sign-in and product list. It lives in `%APPDATA%\SEER Pharmacy\server.json`.
- **When a pharmacy moves to another server**, a PC set up with its code follows it by itself: when the
  app starts, and when the server stops answering, it asks SEER Control where the pharmacy is now. It
  stays signed in (same database), and an app with unsaved work (a cart with items) reloads only once
  that is done. SEER Control being down never stops a pharmacy: the PC keeps the address it has.
- **PCs from before pharmacy codes** keep the server they had, so updating changes nothing at the
  counter. Once that server serves many pharmacies (below), it tells them their pharmacy's code, and
  from then on they follow it like the others.
- **Updates:** a new release is built only when asked for: push the commit to the `desktop-release`
  branch (`git push origin main:desktop-release`), push a tag named `desktop-v…`, or start the workflow by hand
  in GitHub → Actions (`.github/workflows/desktop.yml`, on GitHub's Windows machines). The installed app
  downloads it in the background (it checks every 30 minutes) and installs it the next time the app is
  closed, or straight away with **Update ready — restart**. SEER Control's address is built into the
  installer from the repo variable **`SEER_CONTROL_URL`** (GitHub → Settings → Secrets and variables →
  Actions → Variables); set it before the first release that should ask for pharmacy codes.
- **Keys:** Ctrl+1 / 2 / 3 switch apps, F5 reloads the app on screen, F11 full screen, Ctrl + / − zoom.
- **Memory:** an app not looked at for 10 minutes is closed in the background (each open app is a whole
  browser page, ~45 MB) and reopens from its tab; one with unsaved work (items in the cart, a delivery or a
  count being entered) stays open. All three open: about 400 MB.
- **How it works:** Electron. The three apps are built with relative paths (`npm run web`) and packed
  into the installer, served from one address (`seer://app/counter/`, `/inventory/`, `/owner/`) so they
  share the sign-in and the language / theme choice. `desktop/shell` is the sign-in screen and the bar.
  `main.js` hands this PC's server address to the shell and the apps as they load (`/runtime-config.js`),
  looks codes up and follows moves; `server.js` checks typed codes and addresses and SEER Control's
  answers (tests: `node --test "desktop/tests/*.test.js"`).
- **Try it on a PC:** `cd desktop && npm install && npm start` (with `SEER_CONTROL_URL` set to try
  pharmacy codes). Build the installer on Windows with `npm run dist` (output in `desktop/dist`).

## Many pharmacies on one server

The same API runs one pharmacy (only `DATABASE_URL`, as above) or **many pharmacies, each with its
own database**: nothing is shared between pharmacies. Pharmacies are created, watched and suspended
from **seer-control**, the owners' controller (its own private repo), not by hand.

| setting on the API's host | what it is |
|---|---|
| `DIRECTORY_URL` | the list of pharmacies on this server: a small database of its own (e.g. `seer_directory`) |
| `PHARMACY_DB_TEMPLATE` | where a new pharmacy's database is made; `{name}` is its name: `postgresql://user:pass@host/{name}?sslmode=require` |
| `PHARMACY_DB_ADMIN_URL` | optional: a connection allowed to `CREATE DATABASE` (default: `DIRECTORY_URL`) |
| `CONTROL_TOKEN` | a long random key; seer-control has the same one. Make one: `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| `DEFAULT_PHARMACY` | the pharmacy served on plain `/api/...`: the first pharmacy's existing websites and PCs |

- Every pharmacy is at **`/p/<code>/api/...`**. Its code, e.g. `7K2Q-9XMD`, is what its staff type on a
  new PC (dashes, spaces and letter case don't matter).
- A new pharmacy (from seer-control) gets its database, the starter catalog, its name and its owner login.
- A suspended pharmacy is refused (sign-in and everything else) within 15 seconds; reactivating it
  brings it back with all its data.
- seer-control talks to `/internal/...` with the `CONTROL_TOKEN` and only ever gets **totals and health**
  (sales today and this month, last sale, last sign-in, offline sales, open alerts, database size), never
  single sales, customers or patients.
- Code: `api/pharmacy_api/pharmacies.py` (the list, the databases, the totals) and
  `api/pharmacy_api/routes/internal.py` (what seer-control may do). Tests: `api/tests/test_pharmacies.py`.

**Switching the live server over, without the shop noticing:**

1. In Neon (SQL Editor), make the list's database once: `CREATE DATABASE seer_directory;`
2. On the Render service, add `DIRECTORY_URL` (the Neon address ending in `/seer_directory`),
   `PHARMACY_DB_TEMPLATE` (the same address with `/{name}` in place of the database name), `CONTROL_TOKEN`,
   and `DEFAULT_PHARMACY` = a code you choose for the first pharmacy, e.g. `BETEL-0001`. Leave
   `DATABASE_URL` and `OWNER_USERNAME` / `OWNER_PASSWORD` as they are. Use Neon's direct address (without
   `-pooler`) for these: making a database needs a direct connection.
3. Redeploy. On start the API puts `DATABASE_URL` on the list as `BETEL-0001`, so the shop's websites
   and PCs keep working on `/api/...` exactly as before, and `OWNER_*` still resets its owner.
4. In seer-control, **Add existing pharmacy** with that code. From then on, new pharmacies come from
   seer-control.

**Websites for every pharmacy.** Instead of three Vercel projects per pharmacy (each with that
pharmacy's `VITE_API_URL`), one Counter, one Inventory and one Owner site can serve every pharmacy: set
**`VITE_CONTROL_URL`** (SEER Control's address) instead of `VITE_API_URL`. The first time a site is opened
in a browser it asks **"Which pharmacy?"**; the code is looked up in SEER Control and kept in that browser,
which then follows the pharmacy when it moves, like the PCs. The sign-in page shows only the pharmacy's
name: its code and switching pharmacy are for SEER's team, not the shop. To set a browser up again, open
the site with `?setup` (asks for a code) or `?pharmacy=7K2Q-9XMD` (fills the code in; still confirmed with
**Connect**); either is refused while offline sales wait. On the desktop app, the team presses
**Ctrl+Shift+P** on the sign-in screen to connect the PC to another pharmacy. Code: `apps/shared/src/lib/pharmacy.ts`.

**A pharmacy on a server of its own** (a big client, or one running in the shop): deploy `api/` for it
in the same many-pharmacies mode (its own `DIRECTORY_URL`, `PHARMACY_DB_TEMPLATE` and `CONTROL_TOKEN`),
add it on SEER Control's **Servers** page, and create the pharmacy there.

**Moving to another host** (leaving Neon / Render, or a bigger server):

1. Stop the API on the old host (so no sale goes into a database that is being copied). PCs and
   browsers carry on offline and keep their sales.
2. Copy the databases with `pg_dump` / `pg_restore`: `seer_directory` and every `pharmacy_…`.
3. Deploy `api/` on the new host with the same settings (pointing at the new databases).
4. In SEER Control → Servers, give the server its new address.

PCs and browsers set up with a pharmacy code follow within minutes (at the latest when they next start),
still signed in, and send the sales they kept. Sites built for one pharmacy with `VITE_API_URL` need that
setting changed and a redeploy, unless it is the pharmacy's own domain name (then only the domain moves).

## Look & feel: SEER

The pharmacy apps are the pharmacy edition of SEER and uses the same design system as the restaurant apps
(`FraolFikru/Management`, `apps/owner`, `apps/cashier`, `apps/manager`): true-dark surfaces with a light
theme, the SEER roots logo, a left sidebar (Main menu / Owner / Support), a sticky top bar with the
EN / አማ / OM language switch and the theme switch, stat cards with change pills, the Revenue-vs-Expenses
line chart, the Payment Methods card, the cashier's tile grid and order panel, and the manager's
low-stock cards. Styles live in each app's `src/seer.css` (same tokens as SEER's `style.css`).

**Languages:** English, Amharic and Afaan Oromoo. Phrases shared with SEER reuse SEER's own wording
(each app's `src/lib/locales.ts`); a phrase with no translation falls back to English.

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

### Stock-In
Each item on a delivery is filled in three steps: **1 · What arrived** (batch, expiry, quantity in boxes
or strips), **2 · What you paid** (buy price for one box or strip, as on the invoice, with the cost of the
other unit and the line total worked out), **3 · Selling price**. Step 3 is a price check, not a form:
the shelf prices stay as they are unless you tap **Change price**, and it shows the strip and the box
side by side, each with what the shop makes in birr and its margin against this delivery's cost. The
box gets its own margin because it is often sold cheaper than its strips (the bulk discount is shown).
If the new cost is higher than the stock already on the shelf, the screen says so. A delivery only
sends prices when they were changed, and it carries one `client_uuid`, so a retry never records it twice.

### Receipts, returns and stock counts
- **Receipts:** after a sale, **Print receipt** (80 mm or 58 mm receipt printer, or A4), or tick
  **Print after every sale**. Tap a sale in **Today's sales** to reprint it. These are shop receipts; a
  VAT invoice for the tax office still comes from the shop's registered sales register machine.
- **Returns:** in **Today's sales**, tap a sale → **Return items**: how many of each item, a reason, how the
  money goes back (Cash / Telebirr / CBE Birr) and whether the item goes back on the shelf. Staff can take
  back today's sales, the owner any day. Returns come off sales, VAT and profit on the day they happen and
  show in Transactions as money out. A sale with returns can't also be voided.
- **Stock count:** **Inventory → Stock count**: pick a product, enter what is on the shelf per batch, give
  a reason (count, damaged, expired, lost/stolen, found, other). Only differences are saved, valued at the
  buy price, with who and when; the history shows what went missing in the last 30 days.

### Inventory views
**In stock**, **Low / Missing** (at or below reorder level, with a copyable supplier order list and a
CSV download), **Prices** (shelf prices with strip and box margins against the newest stock, and a
"below the minimum" filter; change prices here outside a delivery), **Slow movers** (nothing sold in
60 days), and **Expired** (take off the shelf).

### Roles
| | staff (pharmacist / cashier) | owner |
|---|---|---|
| Counter, Stock-In, Inventory, Push | ✓ | ✓ |
| Void a sale (sales are never deleted) | — | ✓ |
| Price override / manual discount at the counter | — | ✓ |
| Set a strip or box price below the minimum margin (10 %) | — | ✓ |
| Buy/Sell charts, Expenses, Tax, Payroll, Settings, Users | — | ✓ |

Routes check **permissions**, not role names (`auth.PERMISSIONS`). Adding a role is a one-line change.
If a supplier raises their price but staff doesn't change the shelf price, the goods are still
received and the owner gets a "margin low" alert. The strip and the box are checked separately.

### Cross-module hooks (`services.py`)
| event | side effects (same transaction) |
|---|---|
| `sale.completed` | low-stock alert, clear push on emptied batches, stock-shortfall alert |
| `sale.voided` | stock returned to its batch, stale alerts resolved |
| `stock.received` | low-stock alerts resolved when stock is covered |
| `payroll.paid` | expense rows: gross salary + 11 % employer pension (feeds the Buy chart) |

### Sign-in and live data
- Sign-in is always on. Each app opens on a SEER-style sign-in screen (username + password or PIN) and has
  **Sign out** in the sidebar. The Owner app's pages need the owner role; Counter and Inventory work
  for staff too.
- Every change (sale, stock-in, push-to-sell, price, count) is sent straight to the server and the
  screen waits for its answer. If it is refused, the screen says why and nothing is saved.
- **Selling offline:** a sale that can't reach the server within 6 seconds (no internet, or Wi-Fi with
  no internet behind it) is kept on the computer with the time it was made, the stock on screen goes down
  at once, and the top bar shows "Offline · N waiting". When the server answers again the waiting sales are
  sent to `POST /api/sync` by themselves; each has a `client_uuid`, so a sale sent twice is recorded once
  (also when two copies arrive at the same moment). Sales the server refuses are listed in red in
  **Today's sales** with the reason. The queue is shared by every app and tab on the computer, only one
  sends at a time, and a sale is never kept only in memory (if storage is full the saved product list makes
  room, otherwise the counter says the sale was not saved). Stock-in, prices and the Owner pages still
  need the internet.
- The last product list is saved on the computer, so the apps open straight away, also offline, with a
  banner saying what can and can't be done until the connection is back.
- Each app reloads its data every 30 seconds while it is open, as soon as the tab comes back, and 10
  seconds after a failed load. The badge at the top shows `Online` / `Offline`.
- The API sleeps on Render's free plan: the first request after a quiet period can take up to a minute.
  A saved sign-in opens the apps at once and is checked in the background; a sale made meanwhile waits in
  the offline queue.

### Expenses
Owner app → **Expenses** records the bills the shop pays: rent, electricity, water, internet & phone,
licence & EFDA fees, repairs, transport, cleaning & supplies, bank charges, other. Each has an amount,
the date paid (up to a year back), how it was paid (cash, Telebirr, CBE Birr, bank transfer) and a note.
They count in Buy / Sell's "net after expenses", in Transactions and its Excel file. A wrong entry can be
deleted (the audit log keeps it); salaries and the 11% pension arrive from Payroll and are changed there.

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
cd api && python -m pytest -q                     # the server: flow tests
TEST_DATABASE_URL=postgresql://user@host/db python -m pytest -q   # the same on PostgreSQL (wipes that database)
cd apps/shared && npm install && npm test         # the apps: pricing, offline sales queue, money, price check
node apps/shared/sync.mjs --check                 # every app has the current shared code
```
GitHub runs all of these, plus a build of each app, on every push (`.github/workflows/checks.yml`).
The flow tests cover: sale → FEFO batch deduction → tax and finance update, box/strip and inclusive VAT,
split payments, push ranking and counter discount, sync idempotency and rejection, offline shortfall,
role limits, the margin floor (strip and box, at Stock-In and on price edits), payroll → expenses → Buy chart, PAYE brackets, login lockout, demo seed
loading, and the SQLite export being current.

## Schema changes
Edit `db/postgres/001_schema.sql`, then run `python db/tools/export_sqlite.py`. Run
`python db/tools/gen_demo_seed.py` to rebuild the demo data. The demo is generated by driving the
real services with a simulated clock, so its totals are always consistent. Write SQL with `?`
placeholders and no engine-specific functions (see `db.py`).
