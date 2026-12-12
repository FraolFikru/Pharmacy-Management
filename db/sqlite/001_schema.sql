-- =====================================================================
-- GENERATED FILE — do not edit by hand.
-- Source: db/postgres/001_schema.sql
-- Regenerate: python db/tools/export_sqlite.py
-- Timestamps are stored as ISO-8601 UTC text, dates as YYYY-MM-DD text.
-- The API always writes timestamps explicitly, so the CURRENT_TIMESTAMP
-- defaults below are only a fallback for hand-written SQL.
-- =====================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
    pin_hash         TEXT NOT NULL,
    active           BOOLEAN NOT NULL DEFAULT TRUE,
    failed_attempts  INTEGER NOT NULL DEFAULT 0,
    locked_until     TEXT,
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Staff only: which apps this login opens (comma list of counter, inventory).
    -- The owner always gets all three.
    apps             TEXT NOT NULL DEFAULT 'counter,inventory'
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    phone       TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- kind = 'medicine' (VAT-exempt, box -> strip splitting)
--      | 'cosmetic' (lotions, deodorants, diapers ... 15 % VAT)
-- EFDA List of Medicines for Community Pharmacy (LMCP, 5th edition, 2021): one
-- row per generic + dosage form. Loaded from db/reference/lmcp.json on start.
CREATE TABLE IF NOT EXISTS reference_medicines (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    section       TEXT NOT NULL,
    section_name  TEXT NOT NULL,
    chapter       TEXT NOT NULL,
    chapter_name  TEXT NOT NULL,
    generic       TEXT NOT NULL,
    form          TEXT NOT NULL,
    strengths     TEXT NOT NULL DEFAULT '',
    aware         TEXT,
    controlled    BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_reference_medicines_generic ON reference_medicines (generic);

CREATE TABLE IF NOT EXISTS products (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    kind               TEXT NOT NULL CHECK (kind IN ('medicine', 'cosmetic')),
    name               TEXT NOT NULL,
    generic_name       TEXT,
    category           TEXT,
    barcode            TEXT UNIQUE,
    pack_unit          TEXT NOT NULL DEFAULT 'pc',
    base_unit          TEXT NOT NULL DEFAULT 'pc',
    units_per_pack     INTEGER NOT NULL DEFAULT 1 CHECK (units_per_pack >= 1),
    sell_price_unit    INTEGER NOT NULL DEFAULT 0,
    sell_price_pack    INTEGER NOT NULL DEFAULT 0,
    vat_rate_bp        INTEGER NOT NULL DEFAULT 0,
    reorder_level      INTEGER NOT NULL DEFAULT 0,
    alert_window_days  INTEGER NOT NULL DEFAULT 90,
    requires_rx        BOOLEAN NOT NULL DEFAULT FALSE,
    reference_id       INTEGER,
    active             BOOLEAN NOT NULL DEFAULT TRUE,
    created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_products_name ON products (name);

CREATE INDEX IF NOT EXISTS idx_products_generic ON products (generic_name);

-- A purchase = one Stock-In event (supplier invoice). Its lines are batches.
CREATE TABLE IF NOT EXISTS purchases (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    client_uuid     TEXT UNIQUE,
    supplier_id     INTEGER REFERENCES suppliers(id),
    invoice_no      TEXT,
    payment_method  TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'telebirr', 'cbe', 'credit')),
    total           INTEGER NOT NULL DEFAULT 0,
    user_id         INTEGER REFERENCES users(id),
    purchased_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS batches (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id         INTEGER NOT NULL REFERENCES products(id),
    purchase_id        INTEGER REFERENCES purchases(id),
    batch_no           TEXT NOT NULL,
    expiry_date        TEXT,
    qty_received       INTEGER NOT NULL CHECK (qty_received >= 0),
    qty_remaining      INTEGER NOT NULL CHECK (qty_remaining >= 0),
    buy_price_unit     INTEGER NOT NULL DEFAULT 0,
    push_active        BOOLEAN NOT NULL DEFAULT FALSE,
    push_discount_bp   INTEGER NOT NULL DEFAULT 0,
    push_set_by        INTEGER REFERENCES users(id),
    created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_batches_fefo ON batches (product_id, expiry_date);

CREATE TABLE IF NOT EXISTS sales (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    client_uuid       TEXT UNIQUE,
    receipt_no        TEXT,
    user_id           INTEGER REFERENCES users(id),
    sold_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    exempt_total      INTEGER NOT NULL DEFAULT 0,
    taxable_total     INTEGER NOT NULL DEFAULT 0,
    vat_total         INTEGER NOT NULL DEFAULT 0,
    discount_total    INTEGER NOT NULL DEFAULT 0,
    total             INTEGER NOT NULL DEFAULT 0,
    cost_total        INTEGER NOT NULL DEFAULT 0,
    payment_method    TEXT NOT NULL CHECK (payment_method IN ('cash', 'telebirr', 'cbe', 'split')),
    status            TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'void')),
    stock_short       BOOLEAN NOT NULL DEFAULT FALSE,
    offline           BOOLEAN NOT NULL DEFAULT FALSE,
    voided_by         INTEGER REFERENCES users(id),
    void_reason       TEXT,
    voided_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_sales_sold_at ON sales (sold_at);

-- One row per (product, batch) actually drawn. A counter line that spans two
-- batches under FEFO becomes two rows with the same line_no.
CREATE TABLE IF NOT EXISTS sale_items (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id        INTEGER NOT NULL REFERENCES sales(id),
    line_no        INTEGER NOT NULL,
    product_id     INTEGER NOT NULL REFERENCES products(id),
    batch_id       INTEGER REFERENCES batches(id),
    kind           TEXT NOT NULL,
    sell_mode      TEXT NOT NULL CHECK (sell_mode IN ('pack', 'unit')),
    qty_units      INTEGER NOT NULL,
    gross_amount   INTEGER NOT NULL,
    discount       INTEGER NOT NULL DEFAULT 0,
    line_total     INTEGER NOT NULL,
    vat_rate_bp    INTEGER NOT NULL DEFAULT 0,
    vat_amount     INTEGER NOT NULL DEFAULT 0,
    cost_total     INTEGER NOT NULL DEFAULT 0,
    pushed         BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items (sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items (product_id);

-- Customer returns: some or all of a sale's items, refunded. The sale itself
-- is never changed; reports take returns off on the day they happen.
CREATE TABLE IF NOT EXISTS sale_returns (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    client_uuid    TEXT UNIQUE,
    sale_id        INTEGER NOT NULL REFERENCES sales(id),
    user_id        INTEGER REFERENCES users(id),
    returned_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason         TEXT NOT NULL,
    refund_method  TEXT NOT NULL CHECK (refund_method IN ('cash', 'telebirr', 'cbe')),
    restock        BOOLEAN NOT NULL DEFAULT TRUE,
    total          INTEGER NOT NULL DEFAULT 0,
    vat_total      INTEGER NOT NULL DEFAULT 0,
    exempt_total   INTEGER NOT NULL DEFAULT 0,
    taxable_total  INTEGER NOT NULL DEFAULT 0,
    cost_total     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sale_returns_at ON sale_returns (returned_at);

CREATE TABLE IF NOT EXISTS sale_return_items (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id     INTEGER NOT NULL REFERENCES sale_returns(id),
    sale_item_id  INTEGER NOT NULL REFERENCES sale_items(id),
    qty_units     INTEGER NOT NULL CHECK (qty_units > 0),
    amount        INTEGER NOT NULL,
    vat_amount    INTEGER NOT NULL DEFAULT 0,
    cost          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sale_payments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id    INTEGER NOT NULL REFERENCES sales(id),
    method     TEXT NOT NULL CHECK (method IN ('cash', 'telebirr', 'cbe')),
    amount     INTEGER NOT NULL,
    reference  TEXT
);

CREATE TABLE IF NOT EXISTS expenses (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    category   TEXT NOT NULL CHECK (category IN ('payroll', 'pension', 'rent', 'utilities', 'other')),
    amount     INTEGER NOT NULL,
    note       TEXT,
    item       TEXT,             -- what it was for: electricity, water, ... (see services.EXPENSE_ITEMS)
    payment_method TEXT,         -- cash, telebirr, cbe, bank
    ref_type   TEXT,
    ref_id     INTEGER,
    user_id    INTEGER REFERENCES users(id),
    spent_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER REFERENCES users(id),
    full_name     TEXT NOT NULL,
    position      TEXT NOT NULL,
    gross_salary  INTEGER NOT NULL,
    active        BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payroll_runs (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id       INTEGER NOT NULL REFERENCES employees(id),
    period            TEXT NOT NULL,
    gross             INTEGER NOT NULL,
    employee_pension  INTEGER NOT NULL,
    employer_pension  INTEGER NOT NULL,
    paye              INTEGER NOT NULL,
    net_pay           INTEGER NOT NULL,
    status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'paid')),
    paid_at           TEXT,
    paid_by           INTEGER REFERENCES users(id),
    UNIQUE (employee_id, period)
);

-- Stock counts: what was on the shelf against what the system said, per batch.
-- diff < 0 = missing (cost = value lost at the buy price); diff > 0 = found.
CREATE TABLE IF NOT EXISTS stock_adjustments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id  INTEGER NOT NULL REFERENCES products(id),
    batch_id    INTEGER REFERENCES batches(id),
    qty_before  INTEGER NOT NULL,
    qty_after   INTEGER NOT NULL,
    diff        INTEGER NOT NULL,
    cost        INTEGER NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL CHECK (reason IN ('count', 'damaged', 'expired', 'lost', 'found', 'other')),
    note        TEXT,
    user_id     INTEGER REFERENCES users(id),
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_at ON stock_adjustments (created_at);

-- Low stock / stock shortfall / expiry alerts raised by service hooks.
CREATE TABLE IF NOT EXISTS alerts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,
    product_id  INTEGER REFERENCES products(id),
    batch_id    INTEGER REFERENCES batches(id),
    message     TEXT NOT NULL,
    resolved    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Idempotency ledger for /api/sync. One row per client operation UUID.
CREATE TABLE IF NOT EXISTS sync_ops (
    client_uuid  TEXT PRIMARY KEY,
    op_type      TEXT NOT NULL,
    status       TEXT NOT NULL,
    result       TEXT,
    user_id      INTEGER REFERENCES users(id),
    received_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER REFERENCES users(id),
    action      TEXT NOT NULL,
    entity      TEXT,
    entity_id   INTEGER,
    details     TEXT,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Storage temperature log. The drug shop standard (ES 7085:2024, 5.1.4.12 and
-- 5.1.4.15) keeps the fridge at 2-8 °C, checked and recorded twice a day.
-- Readings are tenths of a degree (no floats): 45 = 4.5 °C.
CREATE TABLE IF NOT EXISTS temperature_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    place        TEXT NOT NULL CHECK (place IN ('fridge', 'room')),
    reading_dc   INTEGER NOT NULL,
    in_range     BOOLEAN NOT NULL,
    note         TEXT,
    user_id      INTEGER REFERENCES users(id),
    recorded_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_temperature_logs_at ON temperature_logs (recorded_at);
