# SEER Pharmacy

Counter, stock, expiry and money management for small **Ethiopian pharmacy and cosmetics shops**
(an owner and one or two pharmacists/cashiers), sold as one product to many pharmacies.

- **Three apps** (Counter, Inventory, Owner) on **one API**, as websites and as a Windows desktop app.
- **One database per pharmacy.** Pharmacies are created and watched from
  [seer-control](https://github.com/FraolFikru/seer-control), which only ever sees totals.
- **Offline selling:** the Counter keeps sales on the PC when the server can't be reached and sends
  them later; each carries a `client_uuid`, so a sale is never recorded twice.
- **Ethiopian rules built in:** integer santim, VAT on cosmetics only, PAYE and 7 % / 11 % pension,
  the EFDA medicine list, the ES 7085 fridge log. English, Amharic and Afaan Oromoo.

**Stack:** FastAPI (Python) and PostgreSQL for the API (SQLite for tests and a laptop demo); React +
TypeScript (Vite) for the apps; Electron for the desktop app.

**Design rules:** a central `services.py` owns every state change and its cross-module side effects
(through a small in-process hook bus, inside the same transaction); routes stay thin and check
permissions, not roles; SQL is written once with `?` placeholders and runs on both engines.

## Repository layout

```
api/
  pharmacy_api/
    services.py             every write, plus the hook bus (sale -> stock -> alerts -> finance)
    reports.py              read-only views: catalog, inventory, push queue, charts, tax
    transactions.py         the Transactions list and its Excel export
    money.py                santim maths, VAT, PAYE and pension
    temperature.py          fridge / room temperature log and check reminders
    auth.py                 sign-in (password or PIN), sessions, role -> permission map
    pharmacies.py           many pharmacies on one server, one database each
    db.py                   one SQL dialect for SQLite and PostgreSQL
    migrate.py              brings any database up to date on start
    main.py                 FastAPI app: CORS, error format, routers
    bootstrap.py            startup: owner login from OWNER_USERNAME / OWNER_PASSWORD
    routes/                 one router per area; shared dependencies in routes/__init__.py
  tests/                    flow tests through the HTTP API (FastAPI TestClient)
apps/
  shared/src/               code the three apps share (copied into each app, see below)
  shared/tests/             tests for the shared code (Vitest)
  counter/                  Counter app
  inventory/                Inventory app
  owner/                    Owner app
desktop/                    Windows app (Electron): shell, main process, installer build
db/
  postgres/001_schema.sql   schema, source of truth
  sqlite/001_schema.sql     generated from it (python db/tools/export_sqlite.py)
  seeds/010_reference.sql   settings, suppliers, starter product catalog
  seeds/020_demo.sql        about 11 weeks of demo activity (generated, relative dates)
  reference/lmcp.json       EFDA List of Medicines for Community Pharmacy
  tools/                    SQLite export, demo generator, LMCP parser
```

## Quick start (laptop, SQLite)

```bash
cd api
pip install -r requirements-dev.txt
python -m pharmacy_api init-db --seed demo     # or --seed reference for a clean start
python -m pharmacy_api serve                   # http://localhost:8000/api (docs at /docs)

cd ../apps/counter                             # or apps/inventory, apps/owner
npm install
npm run dev                                    # http://localhost:5173 (proxies /api)
```

Demo logins: **selam / 1234** (owner) · **dawit / 2468** and **hana / 1357** (staff).

For a real install, start from `--seed reference`, then create the owner:

```bash
python -m pharmacy_api create-user selam "Selam Tesfaye" owner 482913
```

Every login has one secret: a password (6–72 characters) or a PIN (4–8 digits). The sign-in screen
has one "Password or PIN" field for both.

A fresh database has the product list but no stock, so the Counter shows every product as "Out of
stock". Receive a delivery in **Inventory → Stock-In** and the Counter can sell right away.

## Deploying

**API:** set `DATABASE_URL=postgresql://…` (`render.yaml` is included). `init-db` is safe on every
deploy: a database that already has data is never re-seeded, and `migrate.py` adds anything new on
start. Set `OWNER_USERNAME` and `OWNER_PASSWORD` (or `OWNER_PIN`) on the host: on every start the API
makes sure that user is an active owner with that secret, which is also how an owner who forgot it gets
back in. Pharmacists are added from the Owner app (Settings → Team logins). On a free hosting plan the
API sleeps when idle and the first request can take up to a minute; a saved sign-in opens the apps at
once, and a sale made meanwhile waits in the offline queue.

**Websites (Vercel): one project per app.** Import the repo, set **Root Directory** to `apps/counter`
(or `apps/inventory`, `apps/owner`) and one environment variable, then deploy; Vercel's Vite defaults
need no changes:

- `VITE_CONTROL_URL` = SEER Control's address: one site serves every pharmacy (see below), or
- `VITE_API_URL` = one pharmacy's server: a site for that pharmacy only.

There is no built-in server: a build with neither stops with a message, and Vercel keeps serving the
last version that worked.

**Desktop app:** see [Desktop app](#desktop-app-windows).

## The three apps

Each app is a standalone Vite project with its own folder, `package.json` and screens. They share one
API and one database, so a sale at the Counter shows in Inventory and the Owner reports right away.

| folder | who uses it | screens |
|---|---|---|
| `apps/counter` | pharmacist / cashier | Counter (sell, today's sales, returns), Help |
| `apps/inventory` | pharmacist / owner | Inventory & Expiry (push-to-sell, low / missing, stock count, prices, slow movers, EFDA list), Stock-In, Temperature log, Help |
| `apps/owner` | owner | Buy / Sell (daily / weekly / monthly), Transactions (Excel download), Expenses, Tax, Payroll, Settings, Help |
| `desktop` | everyone, on the shop PC | the apps above in one Windows app |

**Shared code lives in `apps/shared/src`:** the design (`seer.css`), translations, sign-in, live data
and the offline sales queue, money and pricing maths, and the common screens. Each app is deployed on
its own, so it keeps a copy in its own `src/`; the copies start with a `GENERATED` line. Edit
`apps/shared/src`, then run `node apps/shared/sync.mjs`. `node apps/shared/sync.mjs --check` fails if a
copy was edited by hand or not updated; CI and the desktop build run it.

**Design and languages:** the SEER design system shared with SEER's other apps (dark surfaces with a
light theme, sidebar, top bar with the language and theme switches). English, Amharic and Afaan
Oromoo; English strings are the keys in `lib/locales.ts`, so a missing translation falls back to English.

## Desktop app (Windows)

`desktop/` is **SEER Pharmacy for Windows**: one window and one sign-in. The owner sees all three apps
as tabs; a pharmacist / cashier sees only the apps the owner gave them in **Owner → Settings → Team
logins**. Signing out anywhere signs out of all of them.

- **Install:** download `SEER-Pharmacy-Setup-<version>.exe` from
  [Releases](https://github.com/FraolFikru/Pharmacy-Management/releases) and run it. Windows may say
  "Windows protected your PC" because the installer is not code-signed: **More info → Run anyway**.
- **First start on a PC:** one installer serves every pharmacy, so it asks once for the pharmacy's
  code (e.g. `7K2Q-9XMD`). SEER Control says where that pharmacy's server is, and the server is checked
  before anything is kept (`%APPDATA%\SEER Pharmacy\server.json`). A pharmacy that runs its own server can
  use its address instead. After that the sign-in screen shows only the pharmacy's name; SEER staff
  connect a PC to another pharmacy with **Ctrl+Shift+P** on the sign-in screen. That works only when no
  offline sales are still on the PC, and clears the previous pharmacy's saved sign-in and product list.
- **When a pharmacy moves to another server**, a PC set up with its code follows by itself (on start,
  and when the server stops answering), stays signed in, and reloads an app with unsaved work (a cart
  with items) only once that work is done. SEER Control being down never stops a pharmacy.
- **PCs installed before pharmacy codes** keep the server they had; once that server serves many
  pharmacies it tells them their code, and from then on they follow it like the others.
- **Releases** are built only when asked for: push to the `desktop-release` branch
  (`git push origin main:desktop-release`), push a tag `desktop-v…`, or run the workflow by hand
  (`.github/workflows/desktop.yml`, on GitHub's Windows runners). Installed copies check every 30 minutes,
  download in the background and install when the app is closed (or at once with **Update ready —
  restart**). SEER Control's address is built in from the repository variable **`SEER_CONTROL_URL`**
  (Settings → Secrets and variables → Actions → Variables); without it, PCs are set up by server address.
- **Keys:** Ctrl+1 / 2 / 3 switch apps, F5 reloads the app on screen, F11 full screen, Ctrl + / − zoom.
- **Memory:** an app not looked at for 10 minutes is closed in the background (each open app is a
  browser page, about 45 MB) and reopens from its tab; one with unsaved work stays open.
- **How it works:** the three apps are built with relative paths (`npm run web`) and served from one
  address (`seer://app/counter/`, `/inventory/`, `/owner/`), so they share the sign-in and the language /
  theme choice. `desktop/shell` is the sign-in screen and the tab bar; `main.js` hands the pharmacy's
  server address to the pages as they load (`/runtime-config.js`), looks codes up and follows moves;
  `server.js` validates typed codes, addresses and SEER Control's answers.
- **Run it locally:** `cd desktop && npm install && npm start` (set `SEER_CONTROL_URL` to try pharmacy
  codes). Build the installer on Windows with `npm run dist` (output in `desktop/dist`).

## Many pharmacies on one server

The same API runs a single pharmacy (only `DATABASE_URL`) or **many pharmacies, each with its own
database**; nothing is shared between them. Pharmacies are created, watched and suspended from
[seer-control](https://github.com/FraolFikru/seer-control).

| setting on the API's host | what it is |
|---|---|
| `DIRECTORY_URL` | the list of pharmacies on this server: a small database of its own (e.g. `seer_directory`) |
| `PHARMACY_DB_TEMPLATE` | where a new pharmacy's database is made; `{name}` is its name: `postgresql://user:pass@host/{name}?sslmode=require` |
| `PHARMACY_DB_ADMIN_URL` | optional: a connection allowed to `CREATE DATABASE` (default: `DIRECTORY_URL`) |
| `CONTROL_TOKEN` | a long random key that seer-control also has: `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| `DEFAULT_PHARMACY` | the pharmacy served on plain `/api/...` (the first pharmacy's existing websites and PCs) |

- Every pharmacy is served at **`/p/<code>/api/...`**. Codes ignore dashes, spaces and letter case.
- A new pharmacy gets its database, the starter catalog, its name and its owner login.
- A suspended pharmacy is refused (sign-in and everything else) within 15 seconds; reactivating it
  brings it back with all its data.
- seer-control calls `/internal/...` with the `CONTROL_TOKEN` and only ever gets **totals and health**
  (sales today and this month, last sale, last sign-in, offline sales, open alerts, database size),
  never single sales, customers or patients.
- Code: `api/pharmacy_api/pharmacies.py` and `api/pharmacy_api/routes/internal.py`; tests:
  `api/tests/test_pharmacies.py`.

**Turning it on for a server that already runs one pharmacy:**

1. Create the list's database once, e.g. `CREATE DATABASE seer_directory;`
2. On the API's host, add `DIRECTORY_URL` (the address ending in `/seer_directory`),
   `PHARMACY_DB_TEMPLATE` (the same address with `/{name}` as the database name), `CONTROL_TOKEN`, and
   `DEFAULT_PHARMACY` = a code for the existing pharmacy, e.g. `BETEL-0001`. Keep `DATABASE_URL` and
   `OWNER_USERNAME` / `OWNER_PASSWORD`. On Neon, use the direct address (without `-pooler`): creating a
   database needs a direct connection.
3. Redeploy. On start the API registers `DATABASE_URL` as `BETEL-0001`, so the existing websites and PCs
   keep working on `/api/...`.
4. In seer-control, **Add existing** with that code. New pharmacies are created there from then on.

**Websites for every pharmacy:** with `VITE_CONTROL_URL`, one Counter, one Inventory and one Owner site
serve every pharmacy. The first time a site is opened in a browser it asks **"Which pharmacy?"**; the
code is looked up in SEER Control and kept in that browser, which then follows the pharmacy when it
moves. The sign-in page shows only the pharmacy's name. SEER staff set a browser up again by opening the
site with `?setup` (asks for a code) or `?pharmacy=7K2Q-9XMD` (fills it in; still confirmed with
**Connect**); both are refused while offline sales are waiting. Code: `apps/shared/src/lib/pharmacy.ts`.

**A pharmacy on a server of its own** (a large client, or a server in the shop): deploy `api/` for it
in the same mode (its own `DIRECTORY_URL`, `PHARMACY_DB_TEMPLATE` and `CONTROL_TOKEN`), add it on SEER
Control's **Servers** page, and create the pharmacy there.

**Moving to another host:**

1. Stop the API on the old host, so no sale goes into a database being copied. PCs and browsers carry
   on offline and keep their sales.
2. Copy the databases with `pg_dump` / `pg_restore`: `seer_directory` and every `pharmacy_…`.
3. Deploy `api/` on the new host with the same settings, pointing at the new databases.
4. In SEER Control → Servers, give the server its new address.

PCs and browsers set up with a code follow within minutes (at the latest when they next start), still
signed in, and send the sales they kept. Sites built with `VITE_API_URL` need that setting changed and a
redeploy, unless it points at the pharmacy's own domain name.

## How it works

### Money, units, VAT
- All money is **integer santim** (100 = 1 ETB) end to end; there are no floats.
- Stock is held in the **smallest sellable unit**: Panadol is `1 box = 10 strips`. The counter sells by
  strip or by box (the box can be cheaper), and stock-in is entered in boxes or strips, never inferred.
- **Medicines are VAT-exempt; cosmetics and personal care carry 15 % VAT**, included in the shelf price
  (VAT = price × 15/115, setting `prices_include_vat`).

### Counter (FEFO)
Each line is allocated **first-expiry-first-out** across batches, and **expired batches are never
sold**. A line that spans two batches is stored as two `sale_items` rows, so cost of goods and push
discounts stay exact per batch. Payment is Cash, Telebirr, CBE Birr, or a split (the parts must add up
to the total).

### Expiry & push-to-sell
Every product has its own **alert window in days** (a fast mover like Panadol 60, a slow inhaler 120).
Batches inside their window form the **push queue, ranked by cash at risk** (`qty_remaining ×
buy_price`). Staff can mark a batch "push", which shows a badge at the counter, with a discount of up to
20 % (the owner can go higher), applied only to units drawn from that batch.

### Stock-In
Each item on a delivery has three steps: **what arrived** (batch, expiry, quantity in boxes or strips),
**what was paid** (buy price per box or strip, as on the invoice, with the other unit's cost and the
line total worked out) and **selling price**. The last step is a price check: shelf prices stay as they
are unless **Change price** is used, and the strip and the box each show the profit in birr and the
margin against this delivery's cost (a box is often sold cheaper than its strips, so it is checked on
its own). A cost rise against the stock already on the shelf is flagged. A delivery sends prices only
when they were changed, and keeps one `client_uuid` until it is saved, so a retry never records it twice.

### Receipts, returns, stock counts
- **Receipts:** **Print receipt** after a sale (80 mm or 58 mm receipt printer, or A4), or **Print after
  every sale**; reprint from **Today's sales**. These are shop receipts; the VAT invoice still comes from
  the shop's registered sales register machine.
- **Returns:** from **Today's sales**: quantities, a reason, how the money goes back (Cash / Telebirr /
  CBE Birr) and whether the item goes back on the shelf. Staff can take back today's sales, the owner
  any day. Returns reduce sales, VAT and profit on the day they happen and show in Transactions as money
  out. A sale with returns can't also be voided.
- **Stock count:** **Inventory → Stock count**: what is on the shelf per batch, with a reason (count,
  damaged, expired, lost, found, other). Only differences are saved, valued at the buy price, with who and
  when.

### Inventory views
**In stock**; **Low / Missing**: only the products the owner chose to watch, at or below their alert
level, with a supplier order list to copy or download as CSV (a product with no level never alerts);
**Prices**: shelf prices with strip and box margins against the newest stock, and a "below the minimum"
filter; **Slow movers** (nothing sold in 60 days); **EFDA list**: link each medicine to its entry on
the EFDA List of Medicines for Community Pharmacy (controlled medicines always require a prescription).
Expired batches still on the shelf show as a banner and a loss-at-cost card above the tabs.

### Temperature log
Following the drug shop standard ES 7085, the fridge (2–8 °C) and room temperatures are recorded twice
a day at the shop's own check times (default 08:00 and 14:00). Each check has a window, so a reading
always belongs to one check; the Counter and Inventory show a banner when a check is due or the last
reading was out of range, and the reading can be typed right there. **Inventory → Temperature log** has
the history.

### Roles
| | staff (pharmacist / cashier) | owner |
|---|---|---|
| Counter, Stock-In, Inventory, push-to-sell | ✓ | ✓ |
| Void a sale (sales are never deleted) | — | ✓ |
| Price override / manual discount at the counter | — | ✓ |
| Set a strip or box price below the minimum margin (10 %) | — | ✓ |
| Buy / Sell, Transactions, Expenses, Tax, Payroll, Settings, team logins | — | ✓ |

Routes check **permissions**, not role names (`auth.PERMISSIONS`), so adding a role is a one-line
change. If a supplier raises their price and the shelf price stays, the goods are still received and the
owner gets a "margin low" alert; the strip and the box are checked separately.

### Cross-module hooks (`services.py`)
| event | side effects (same transaction) |
|---|---|
| `sale.completed` | low-stock alert, clear push on emptied batches, stock-shortfall alert |
| `sale.voided` | stock returned to its batch, stale alerts resolved |
| `stock.received` | low-stock alerts resolved when stock is covered |
| `payroll.paid` | expense rows: gross salary + 11 % employer pension |

### Sign-in and live data
- Every app opens on a sign-in screen (username + password or PIN) and has **Sign out** in the sidebar.
  The Owner app's pages need the owner role; Counter and Inventory work for staff too.
- Every change (sale, stock-in, push-to-sell, price, count) is sent straight to the server and the
  screen waits for its answer; if it is refused, the screen says why and nothing is saved.
- **Selling offline:** a sale that can't reach the server within 6 seconds (no internet, or Wi-Fi
  without internet behind it) is kept on the computer with the time it was made, the stock on screen
  goes down at once, and the top bar shows "Offline · N waiting". When the server answers again the
  waiting sales go to `POST /api/sync` by themselves; each has a `client_uuid`, so a sale sent twice is
  recorded once, also when two copies arrive at the same moment. Refused sales are listed in red in
  **Today's sales** with the reason. The queue is shared by every app and tab on the computer, only one
  sends at a time, and a sale is never kept only in memory. Stock-in, prices and the Owner pages need
  the internet.
- The last product list is saved on the computer, so the apps open straight away, also offline.
- Each app reloads its data every 30 seconds while open, when the tab comes back, and 10 seconds after
  a failed load. The badge in the top bar shows `Online` / `Offline`.

### Expenses
Owner app → **Expenses** records the bills the shop pays: rent, electricity, water, internet and phone,
licence and EFDA fees, repairs, transport, cleaning and supplies, bank charges, other; each with an
amount, the date paid (up to a year back), how it was paid (cash, Telebirr, CBE Birr, bank transfer) and
a note. Bills count in Buy / Sell (Buy = stock + payroll + bills, and in Latest activity), in
Transactions and its Excel file. A wrong entry can be deleted (the audit log keeps it); salary and
pension rows come from Payroll and are changed there.

### Payroll (Ethiopia)
PAYE follows **Income Tax (Amendment) Proclamation No. 1395/2025**, monthly:
0–2,000 exempt · 2,001–4,000 15 % · 4,001–7,000 20 % · 7,001–10,000 25 % · 10,001–14,000 30 % ·
over 14,000 35 %, on gross salary. Pension is 7 % deducted from the employee plus 11 % paid by the shop
on top (Proclamation 1268/2022). **Mark paid** posts both as expenses.

### Tax view
Monthly: VAT-exempt medicine sales, 15 % cosmetic sales (gross / net / output VAT), payment-channel
totals (split payments counted per channel) and payroll withholding. A working summary for the
accountant; input VAT on purchases is not deducted.

## Tests

```bash
cd api && python -m pytest -q                                      # the API: flow tests
TEST_DATABASE_URL=postgresql://user@host/db python -m pytest -q    # the same on PostgreSQL (wipes that database)
cd apps/shared && npm install && npm test                          # shared app code: pricing, offline queue, money, price check
node apps/shared/sync.mjs --check                                  # every app has the current shared code
node --test desktop/tests/*.test.js                                # desktop: codes, addresses, SEER Control answers
```

GitHub runs these, plus a build of each app, on every push (`.github/workflows/checks.yml`). The flow
tests cover sale → FEFO batch deduction → tax and finance, box/strip and inclusive VAT, split payments,
push ranking and counter discount, sync idempotency and rejection, offline shortfall, role limits, the
margin floor (strip and box, at Stock-In and on price edits), opt-in low-stock alerts, expenses, payroll
→ expenses → Buy chart, PAYE brackets, sign-in lockout, many pharmacies, demo seed loading and the
SQLite export being current.

## Schema changes

Edit `db/postgres/001_schema.sql`, then run `python db/tools/export_sqlite.py`. Columns added to
existing tables also go in `migrate.py` (`ADDED_COLUMNS`), so live databases get them on start. Run
`python db/tools/gen_demo_seed.py` to rebuild the demo data; it drives the real services with a
simulated clock, so its totals are always consistent. Write SQL with `?` placeholders and no
engine-specific functions (see `db.py`).
