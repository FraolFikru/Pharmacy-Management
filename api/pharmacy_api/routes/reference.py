"""The EFDA List of Medicines for Community Pharmacy (LMCP), for picking a medicine's generic."""
from __future__ import annotations

from fastapi import APIRouter

from .. import services
from ..services import ServiceError
from . import Conn, Depends, Request, get_conn, need

router = APIRouter(prefix="/reference-medicines", tags=["reference"])

SOURCE = "EFDA List of Medicines for Community Pharmacy, 5th edition (2021)"


def _row(r: dict) -> dict:
    r["controlled"] = bool(r["controlled"])
    return r


@router.get("")
def search(request: Request, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    """?q=amox tab — every word must appear in the generic name or dosage form."""
    q = (request.query_params.get("q") or "").strip().lower()
    try:
        limit = max(1, min(int(request.query_params.get("limit", 30)), 100))
    except ValueError:
        raise ServiceError("invalid_field", "limit must be a number.")
    words = q.split()[:6]
    # The EFDA list writes most syrups as "Oral liquid"; pharmacists say syrup.
    one = "LOWER(generic || ' ' || form) LIKE ?"
    syrup = f"({one} OR LOWER(form) LIKE '%oral liquid%' OR LOWER(form) LIKE '%suspension%')"
    where = " AND ".join(syrup if w.startswith("syrup") else one for w in words) or "1 = 1"
    first = f"{words[0]}%" if words else "%"
    rows = conn.all(
        f"SELECT * FROM reference_medicines WHERE {where} "
        # Name starts with the first word, then single-ingredient medicines
        # before combinations, then shorter names.
        "ORDER BY CASE WHEN LOWER(generic) LIKE ? OR LOWER(generic) LIKE ? THEN 0 ELSE 1 END, "
        "CASE WHEN generic LIKE '%+%' THEN 1 ELSE 0 END, LENGTH(generic), generic, id LIMIT ?",
        (*[f"%{w}%" for w in words], first, f"%/{first}", limit))
    total = conn.scalar("SELECT COUNT(*) FROM reference_medicines")
    return {"source": SOURCE, "total": total, "medicines": [_row(r) for r in rows]}


@router.get("/{rid}")
def get_one(rid: int, _: dict = Depends(need("inventory.view")), conn: Conn = Depends(get_conn)):
    ref = services.get_reference(conn, rid)
    if ref is None:
        raise ServiceError("not_found", "Not on the EFDA list.", 404)
    return ref
