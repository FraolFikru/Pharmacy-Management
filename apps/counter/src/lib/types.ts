// GENERATED from apps/shared/src/lib/types.ts. Edit it there, then run: node apps/shared/sync.mjs
// Domain types mirroring the API. All money is integer santim (100 = 1 ETB).

export type Role = "owner" | "staff";
export type Kind = "medicine" | "cosmetic";
export type PayMethod = "cash" | "telebirr" | "cbe";
export type SaleMethod = PayMethod | "split";

export interface User {
  id: number;
  username: string;
  full_name: string;
  role: Role;
  permissions: string[];
  apps?: ("counter" | "inventory" | "owner")[]; // the apps this login opens (older servers leave it out)
}

export interface Batch {
  id: number;
  product_id: number;
  batch_no: string;
  expiry_date: string | null;
  qty_remaining: number;
  buy_price_unit: number;
  push_active: boolean;
  push_discount_bp: number;
  expired: boolean;
}

/** An entry of the EFDA List of Medicines for Community Pharmacy (LMCP, 5th edition, 2021). */
export interface RefMed {
  id: number;
  section: string;
  section_name: string;
  chapter?: string;
  chapter_name?: string;
  generic: string;
  form: string;
  strengths: string;
  aware: "Access" | "Watch" | "Reserve" | null;
  controlled: boolean;
}

export interface Product {
  id: number;
  kind: Kind;
  name: string;
  generic_name: string | null;
  category: string | null;
  barcode: string | null;
  pack_unit: string;
  base_unit: string;
  units_per_pack: number;
  sell_price_unit: number;
  sell_price_pack: number;
  vat_rate_bp: number;
  reorder_level: number;
  alert_window_days: number;
  requires_rx: boolean;
  reference_id?: number | null;
  reference?: RefMed | null;
  batches: Batch[];
  stock_units: number;
  expired_units: number;
}

export interface Catalog {
  generated_at: string;
  today: string;
  products: Product[];
}

export interface CartLine {
  product_id: number;
  sell_mode: "pack" | "unit";
  qty: number;
}

export interface OutboxOp {
  client_uuid: string;
  type: "sale" | "stock_in" | "push" | "product_update";
  payload: Record<string, unknown>;
  created_at: string;
  status: "pending" | "rejected";
  error?: { code: string; message: string };
  label: string;
}

export interface SyncResult {
  client_uuid: string;
  status: "applied" | "duplicate" | "rejected";
  original_status?: string;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
}
