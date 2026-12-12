"""Owner app -> Transactions: every sale, stock-in and expense in one list,
and the same list as an Excel file.

Money in = completed sales. Money out = customer returns (refunds), stock-ins
(purchases) and expenses (payroll, pension, rent, utilities, other). A voided sale is listed with its
status but not counted. Amounts are santim; the Excel file shows ETB.
"""
from __future__ import annotations

from datetime import date
from io import BytesIO

from .db import SHOP_TZ, Conn
from .reports import _utc_bounds
from .services import parse_ts

TYPES = ("sale", "return", "purchase", "expense")
STATUSES = ("completed", "void", "paid", "credit", "refunded")

CATEGORY_LABEL = {
    "sale": "Sale", "return": "Customer return", "stock_in": "Stock-in", "payroll": "Payroll", "pension": "Pension",
    "rent": "Rent", "utilities": "Utilities", "other": "Other expense",
}
ITEM_LABEL = {
    "rent": "Rent", "electricity": "Electricity", "water": "Water", "internet_phone": "Internet & phone",
    "licence_fees": "Licence & EFDA fees", "repairs": "Repairs & maintenance", "transport": "Transport & delivery",
    "cleaning_supplies": "Cleaning & supplies", "bank_charges": "Bank charges", "other": "Other expense",
}
STATUS_LABEL = {"completed": "Completed", "void": "Voided", "paid": "Paid", "credit": "On credit", "refunded": "Refunded"}
PAYMENT_LABEL = {"cash": "Cash", "telebirr": "Telebirr", "cbe": "CBE Birr", "split": "Split", "credit": "Credit",
                 "bank": "Bank transfer"}


def _names(conn: Conn) -> dict[int, str]:
    return {u["id"]: u["full_name"] for u in conn.all("SELECT id, full_name FROM users")}


def _short_list(names: list[str], n: int = 3) -> str:
    seen: list[str] = []
    for x in names:
        if x not in seen:
            seen.append(x)
    head = ", ".join(seen[:n])
    return f"{head} +{len(seen) - n} more" if len(seen) > n else head


def list_transactions(conn: Conn, start: date, end: date, *, kind: str = "all", status: str = "all",
                      q: str = "") -> dict:
    lo, hi = _utc_bounds(start, end)
    users = _names(conn)
    rows: list[dict] = []

    if kind in ("all", "sale"):
        sales = conn.all(
            "SELECT id, receipt_no, user_id, sold_at, total, vat_total, payment_method, status, void_reason "
            "FROM sales WHERE sold_at >= ? AND sold_at < ?", (lo, hi))
        items: dict[int, list[str]] = {}
        if sales:
            for it in conn.all(
                    "SELECT si.sale_id, p.name FROM sale_items si JOIN products p ON p.id = si.product_id "
                    "JOIN sales s ON s.id = si.sale_id WHERE s.sold_at >= ? AND s.sold_at < ? "
                    "ORDER BY si.sale_id, si.line_no", (lo, hi)):
                items.setdefault(it["sale_id"], []).append(it["name"])
        for s in sales:
            names = items.get(s["id"], [])
            n = len(set(names))
            desc = f"{n} item{'s' if n != 1 else ''}: {_short_list(names)}" if names else "Sale"
            if s["status"] == "void" and s["void_reason"]:
                desc += f" (voided: {s['void_reason']})"
            rows.append({
                "id": s["receipt_no"] or f"R{s['id']:06d}", "type": "sale", "ref_id": s["id"],
                "at": parse_ts(s["sold_at"]).isoformat(), "category": "sale", "description": desc,
                "amount": s["total"], "vat": s["vat_total"], "payment": s["payment_method"],
                "status": s["status"], "by": users.get(s["user_id"], ""),
            })

    if kind in ("all", "return"):
        rets = conn.all(
            "SELECT r.id, r.sale_id, r.returned_at, r.reason, r.refund_method, r.restock, r.total, r.vat_total, "
            "r.user_id, s.receipt_no FROM sale_returns r JOIN sales s ON s.id = r.sale_id "
            "WHERE r.returned_at >= ? AND r.returned_at < ?", (lo, hi))
        names: dict[int, list[str]] = {}
        if rets:
            for it in conn.all(
                    "SELECT ri.return_id, p.name FROM sale_return_items ri JOIN sale_items si ON si.id = ri.sale_item_id "
                    "JOIN products p ON p.id = si.product_id JOIN sale_returns r ON r.id = ri.return_id "
                    "WHERE r.returned_at >= ? AND r.returned_at < ?", (lo, hi)):
                names.setdefault(it["return_id"], []).append(it["name"])
        for r in rets:
            rows.append({
                "id": f"RT{r['id']:06d}", "type": "return", "ref_id": r["id"],
                "at": parse_ts(r["returned_at"]).isoformat(), "category": "return",
                "description": f"Return of {r['receipt_no'] or 'sale'}: {_short_list(names.get(r['id'], []))} ({r['reason']})"
                               + ("" if r["restock"] else " · not put back on the shelf"),
                "amount": -r["total"], "vat": -r["vat_total"], "payment": r["refund_method"], "status": "refunded",
                "by": users.get(r["user_id"], ""),
            })

    if kind in ("all", "purchase"):
        for p in conn.all(
                "SELECT pu.id, pu.invoice_no, pu.payment_method, pu.total, pu.user_id, pu.purchased_at, "
                "su.name AS supplier, (SELECT COUNT(*) FROM batches b WHERE b.purchase_id = pu.id) AS lines "
                "FROM purchases pu LEFT JOIN suppliers su ON su.id = pu.supplier_id "
                "WHERE pu.purchased_at >= ? AND pu.purchased_at < ?", (lo, hi)):
            parts = [f"Stock-in from {p['supplier']}" if p["supplier"] else "Stock-in"]
            if p["invoice_no"]:
                parts.append(f"invoice {p['invoice_no']}")
            parts.append(f"{p['lines']} item{'s' if p['lines'] != 1 else ''}")
            rows.append({
                "id": f"P{p['id']:06d}", "type": "purchase", "ref_id": p["id"],
                "at": parse_ts(p["purchased_at"]).isoformat(), "category": "stock_in", "description": " · ".join(parts),
                "amount": -p["total"], "vat": 0, "payment": p["payment_method"],
                "status": "credit" if p["payment_method"] == "credit" else "paid", "by": users.get(p["user_id"], ""),
            })

    if kind in ("all", "expense"):
        for e in conn.all("SELECT id, category, item, amount, note, payment_method, user_id, spent_at FROM expenses "
                          "WHERE spent_at >= ? AND spent_at < ?", (lo, hi)):
            label = ITEM_LABEL.get(e["item"] or "", CATEGORY_LABEL.get(e["category"], e["category"]))
            rows.append({
                "id": f"E{e['id']:06d}", "type": "expense", "ref_id": e["id"],
                "at": parse_ts(e["spent_at"]).isoformat(), "category": e["category"],
                "description": f"{label}: {e['note']}" if e["note"] else label,
                "amount": -e["amount"], "vat": 0, "payment": e["payment_method"], "status": "paid",
                "by": users.get(e["user_id"], ""),
            })

    if status != "all":
        rows = [r for r in rows if r["status"] == status]
    needle = q.strip().lower()
    if needle:
        rows = [r for r in rows if needle in " ".join(
            str(r[k] or "") for k in ("id", "description", "by", "payment")).lower()
            or needle in CATEGORY_LABEL.get(r["category"], "").lower()]
    rows.sort(key=lambda r: r["at"], reverse=True)
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": rows, "totals": totals(rows)}


def totals(rows: list[dict]) -> dict:
    counted = [r for r in rows if r["status"] != "void"]
    money_in = sum(r["amount"] for r in counted if r["amount"] > 0)
    money_out = -sum(r["amount"] for r in counted if r["amount"] < 0)
    return {"count": len(rows), "money_in": money_in, "money_out": money_out, "net": money_in - money_out}


def to_xlsx(data: dict) -> bytes:
    """The list as an Excel workbook: a Transactions sheet and a Summary sheet."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Transactions"
    head = ["Transaction ID", "Date", "Time", "Type", "Category", "Description", "Payment", "By", "Status",
            "Amount (ETB)", "VAT included (ETB)"]
    ws.append(head)
    bold = Font(bold=True)
    fill = PatternFill("solid", fgColor="EDEDED")
    for c in ws[1]:
        c.font = bold
        c.fill = fill
        c.alignment = Alignment(vertical="center")
    type_label = {"sale": "Money in", "return": "Money out", "purchase": "Money out", "expense": "Money out"}
    for r in data["rows"]:
        local = parse_ts(r["at"]).astimezone(SHOP_TZ)
        ws.append([
            r["id"], local.date(), local.strftime("%H:%M"), type_label[r["type"]],
            CATEGORY_LABEL.get(r["category"], r["category"]), r["description"],
            PAYMENT_LABEL.get(r["payment"] or "", r["payment"] or ""), r["by"], STATUS_LABEL.get(r["status"], r["status"]),
            r["amount"] / 100, (r["vat"] or 0) / 100,
        ])
    money = '#,##0.00;[Red]-#,##0.00'
    for row in ws.iter_rows(min_row=2):
        for cell in row:   # a name or note starting with "=" stays text, never a formula Excel would run
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.data_type = "s"
        row[1].number_format = "yyyy-mm-dd"
        row[9].number_format = money
        row[10].number_format = money
    for i, width in enumerate([14, 12, 7, 11, 14, 56, 11, 18, 11, 15, 17], start=1):
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.freeze_panes = "A2"
    if data["rows"]:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(head))}{len(data['rows']) + 1}"

    t = data["totals"]
    sm = wb.create_sheet("Summary")
    for line in (
        ("SEER Pharmacy · Transactions", None),
        ("From", date.fromisoformat(data["start"])),
        ("To", date.fromisoformat(data["end"])),
        ("Transactions", t["count"]),
        ("Money in (ETB)", t["money_in"] / 100),
        ("Money out (ETB)", t["money_out"] / 100),
        ("Net (ETB)", t["net"] / 100),
        ("Voided sales are listed but not counted.", None),
    ):
        sm.append(list(line))
    sm["A1"].font = Font(bold=True, size=13)
    for cell in ("B2", "B3"):
        sm[cell].number_format = "yyyy-mm-dd"
    for cell in ("B5", "B6", "B7"):
        sm[cell].number_format = money
    sm.column_dimensions["A"].width = 40
    sm.column_dimensions["B"].width = 16

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
