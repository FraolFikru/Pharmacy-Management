-- =====================================================================
-- Pharmacy + Cosmetics Retail — shared relational schema (PostgreSQL)
-- ---------------------------------------------------------------------
-- This file is the SOURCE OF TRUTH. db/sqlite/001_schema.sql is
-- generated from it by `python db/tools/export_sqlite.py`.
--
-- Conventions (keep these so the SQLite export stays mechanical):
--   * Money is stored as INTEGER santim (1 ETB = 100 santim). No floats.
--   * Stock quantities are stored in the SMALLEST sellable unit
--     (strip / tablet / piece). A product's `units_per_pack` converts.
--   * Rates are basis points: 1500 bp = 15.00 %.
--   * Timestamps are UTC. Dates (expiry) are plain DATE.
--   * Write one column per line and one statement per blank-line block.
-- =====================================================================

CREATE TABLE IF NOT EXISTS settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
    id               BIGSERIAL PRIMARY KEY,
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
    pin_hash         TEXT NOT NULL,
    active           BOOLEAN NOT NULL DEFAULT TRUE,
    failed_attempts  INTEGER NOT NULL DEFAULT 0,
    locked_until     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Staff only: which apps this login opens (comma list of counter, inventory).
    -- The owner always gets all three.
    apps             TEXT NOT NULL DEFAULT 'counter,inventory'
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     BIGINT NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    phone       TEXT,
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- kind = 'medicine' (VAT-exempt, box -> strip splitting)
--      | 'cosmetic' (lotions, deodorants, diapers ... 15 % VAT)
-- EFDA List of Medicines for Community Pharmacy (LMCP, 5th edition, 2021): one
-- row per generic + dosage form. Loaded from db/reference/lmcp.json on start.
CREATE TABLE IF NOT EXISTS reference_medicines (
    id            BIGSERIAL PRIMARY KEY,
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
    id                 BIGSERIAL PRIMARY KEY,
    kind               TEXT NOT NULL CHECK (kind IN ('medicine', 'cosmetic')),
    name               TEXT NOT NULL,
    generic_name       TEXT,
    category           TEXT,
    barcode            TEXT UNIQUE,
    pack_unit          TEXT NOT NULL DEFAULT 'pc',
    base_unit          TEXT NOT NULL DEFAULT 'pc',
    units_per_pack     INTEGER NOT NULL DEFAULT 1 CHECK (units_per_pack >= 1),
    sell_price_unit    BIGINT NOT NULL DEFAULT 0,
    sell_price_pack    BIGINT NOT NULL DEFAULT 0,
    vat_rate_bp        INTEGER NOT NULL DEFAULT 0,
    reorder_level      INTEGER NOT NULL DEFAULT 0,
    alert_window_days  INTEGER NOT NULL DEFAULT 90,
    requires_rx        BOOLEAN NOT NULL DEFAULT FALSE,
    reference_id       BIGINT,
    active             BOOLEAN NOT NULL DEFAULT TRUE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_products_name ON products (name);

CREATE INDEX IF NOT EXISTS idx_products_generic ON products (generic_name);

-- A purchase = one Stock-In event (supplier invoice). Its lines are batches.
CREATE TABLE IF NOT EXISTS purchases (
    id              BIGSERIAL PRIMARY KEY,
    client_uuid     TEXT UNIQUE,
    supplier_id     BIGINT REFERENCES suppliers(id),
    invoice_no      TEXT,
    payment_method  TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'telebirr', 'cbe', 'credit')),
    total           BIGINT NOT NULL DEFAULT 0,
    user_id         BIGINT REFERENCES users(id),
    purchased_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS batches (
    id                 BIGSERIAL PRIMARY KEY,
    product_id         BIGINT NOT NULL REFERENCES products(id),
    purchase_id        BIGINT REFERENCES purchases(id),
    batch_no           TEXT NOT NULL,
    expiry_date        DATE,
    qty_received       INTEGER NOT NULL CHECK (qty_received >= 0),
    qty_remaining      INTEGER NOT NULL CHECK (qty_remaining >= 0),
    buy_price_unit     BIGINT NOT NULL DEFAULT 0,
    push_active        BOOLEAN NOT NULL DEFAULT FALSE,
    push_discount_bp   INTEGER NOT NULL DEFAULT 0,
    push_set_by        BIGINT REFERENCES users(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_batches_fefo ON batches (product_id, expiry_date);

CREATE TABLE IF NOT EXISTS sales (
    id                BIGSERIAL PRIMARY KEY,
    client_uuid       TEXT UNIQUE,
    receipt_no        TEXT,
    user_id           BIGINT REFERENCES users(id),
    sold_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    exempt_total      BIGINT NOT NULL DEFAULT 0,
    taxable_total     BIGINT NOT NULL DEFAULT 0,
    vat_total         BIGINT NOT NULL DEFAULT 0,
    discount_total    BIGINT NOT NULL DEFAULT 0,
    total             BIGINT NOT NULL DEFAULT 0,
    cost_total        BIGINT NOT NULL DEFAULT 0,
    payment_method    TEXT NOT NULL CHECK (payment_method IN ('cash', 'telebirr', 'cbe', 'split')),
    status            TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'void')),
    stock_short       BOOLEAN NOT NULL DEFAULT FALSE,
    offline           BOOLEAN NOT NULL DEFAULT FALSE,
    voided_by         BIGINT REFERENCES users(id),
    void_reason       TEXT,
    voided_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sales_sold_at ON sales (sold_at);

-- One row per (product, batch) actually drawn. A counter line that spans two
-- batches under FEFO becomes two rows with the same line_no.
CREATE TABLE IF NOT EXISTS sale_items (
    id             BIGSERIAL PRIMARY KEY,
    sale_id        BIGINT NOT NULL REFERENCES sales(id),
    line_no        INTEGER NOT NULL,
    product_id     BIGINT NOT NULL REFERENCES products(id),
    batch_id       BIGINT REFERENCES batches(id),
    kind           TEXT NOT NULL,
    sell_mode      TEXT NOT NULL CHECK (sell_mode IN ('pack', 'unit')),
    qty_units      INTEGER NOT NULL,
    gross_amount   BIGINT NOT NULL,
    discount       BIGINT NOT NULL DEFAULT 0,
    line_total     BIGINT NOT NULL,
    vat_rate_bp    INTEGER NOT NULL DEFAULT 0,
    vat_amount     BIGINT NOT NULL DEFAULT 0,
    cost_total     BIGINT NOT NULL DEFAULT 0,
    pushed         BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items (sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items (product_id);

-- Customer returns: some or all of a sale's items, refunded. The sale itself
-- is never changed; reports take returns off on the day they happen.
CREATE TABLE IF NOT EXISTS sale_returns (
    id             BIGSERIAL PRIMARY KEY,
    client_uuid    TEXT UNIQUE,
    sale_id        BIGINT NOT NULL REFERENCES sales(id),
    user_id        BIGINT REFERENCES users(id),
    returned_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason         TEXT NOT NULL,
    refund_method  TEXT NOT NULL CHECK (refund_method IN ('cash', 'telebirr', 'cbe')),
    restock        BOOLEAN NOT NULL DEFAULT TRUE,
    total          BIGINT NOT NULL DEFAULT 0,
    vat_total      BIGINT NOT NULL DEFAULT 0,
    exempt_total   BIGINT NOT NULL DEFAULT 0,
    taxable_total  BIGINT NOT NULL DEFAULT 0,
    cost_total     BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sale_returns_at ON sale_returns (returned_at);

CREATE TABLE IF NOT EXISTS sale_return_items (
    id            BIGSERIAL PRIMARY KEY,
    return_id     BIGINT NOT NULL REFERENCES sale_returns(id),
    sale_item_id  BIGINT NOT NULL REFERENCES sale_items(id),
    qty_units     INTEGER NOT NULL CHECK (qty_units > 0),
    amount        BIGINT NOT NULL,
    vat_amount    BIGINT NOT NULL DEFAULT 0,
    cost          BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sale_payments (
    id         BIGSERIAL PRIMARY KEY,
    sale_id    BIGINT NOT NULL REFERENCES sales(id),
    method     TEXT NOT NULL CHECK (method IN ('cash', 'telebirr', 'cbe')),
    amount     BIGINT NOT NULL,
    reference  TEXT
);

CREATE TABLE IF NOT EXISTS expenses (
    id         BIGSERIAL PRIMARY KEY,
    category   TEXT NOT NULL CHECK (category IN ('payroll', 'pension', 'rent', 'utilities', 'other')),
    amount     BIGINT NOT NULL,
    note       TEXT,
    item       TEXT,             -- what it was for: electricity, water, ... (see services.EXPENSE_ITEMS)
    payment_method TEXT,         -- cash, telebirr, cbe, bank
    ref_type   TEXT,
    ref_id     BIGINT,
    user_id    BIGINT REFERENCES users(id),
    spent_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT REFERENCES users(id),
    full_name     TEXT NOT NULL,
    position      TEXT NOT NULL,
    gross_salary  BIGINT NOT NULL,
    active        BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payroll_runs (
    id                BIGSERIAL PRIMARY KEY,
    employee_id       BIGINT NOT NULL REFERENCES employees(id),
    period            TEXT NOT NULL,
    gross             BIGINT NOT NULL,
    employee_pension  BIGINT NOT NULL,
    employer_pension  BIGINT NOT NULL,
    paye              BIGINT NOT NULL,
    net_pay           BIGINT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'paid')),
    paid_at           TIMESTAMPTZ,
    paid_by           BIGINT REFERENCES users(id),
    UNIQUE (employee_id, period)
);

-- Stock counts: what was on the shelf against what the system said, per batch.
-- diff < 0 = missing (cost = value lost at the buy price); diff > 0 = found.
CREATE TABLE IF NOT EXISTS stock_adjustments (
    id          BIGSERIAL PRIMARY KEY,
    product_id  BIGINT NOT NULL REFERENCES products(id),
    batch_id    BIGINT REFERENCES batches(id),
    qty_before  INTEGER NOT NULL,
    qty_after   INTEGER NOT NULL,
    diff        INTEGER NOT NULL,
    cost        BIGINT NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL CHECK (reason IN ('count', 'damaged', 'expired', 'lost', 'found', 'other')),
    note        TEXT,
    user_id     BIGINT REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_stock_adjustments_at ON stock_adjustments (created_at);

-- Low stock / stock shortfall / expiry alerts raised by service hooks.
CREATE TABLE IF NOT EXISTS alerts (
    id          BIGSERIAL PRIMARY KEY,
    kind        TEXT NOT NULL,
    product_id  BIGINT REFERENCES products(id),
    batch_id    BIGINT REFERENCES batches(id),
    message     TEXT NOT NULL,
    resolved    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Idempotency ledger for /api/sync. One row per client operation UUID.
CREATE TABLE IF NOT EXISTS sync_ops (
    client_uuid  TEXT PRIMARY KEY,
    op_type      TEXT NOT NULL,
    status       TEXT NOT NULL,
    result       TEXT,
    user_id      BIGINT REFERENCES users(id),
    received_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_log (
    id          BIGSERIAL PRIMARY KEY,
    user_id     BIGINT REFERENCES users(id),
    action      TEXT NOT NULL,
    entity      TEXT,
    entity_id   BIGINT,
    details     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Storage temperature log. The drug shop standard (ES 7085:2024, 5.1.4.12 and
-- 5.1.4.15) keeps the fridge at 2-8 °C, checked and recorded twice a day.
-- Readings are tenths of a degree (no floats): 45 = 4.5 °C.
CREATE TABLE IF NOT EXISTS temperature_logs (
    id           BIGSERIAL PRIMARY KEY,
    place        TEXT NOT NULL CHECK (place IN ('fridge', 'room')),
    reading_dc   INTEGER NOT NULL,
    in_range     BOOLEAN NOT NULL,
    note         TEXT,
    user_id      BIGINT REFERENCES users(id),
    recorded_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_temperature_logs_at ON temperature_logs (recorded_at);
