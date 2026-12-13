"""What seer-control (the owners' controller) may do on this server.

Only in "many pharmacies" mode, and only with the CONTROL_TOKEN:
    Authorization: Bearer <CONTROL_TOKEN>

    GET   /internal/pharmacies                      the list
    POST  /internal/pharmacies                      new pharmacy: database, starter catalog, owner login
    POST  /internal/pharmacies/adopt                put an existing database on the list (the first pharmacy)
    PATCH /internal/pharmacies/{code}               {status: active|suspended} and/or {name}
    POST  /internal/pharmacies/{code}/owner-password  new password / PIN for the owner (unlocks it)
    GET   /internal/pharmacies/{code}/stats         totals and health of one pharmacy
    GET   /internal/stats                           the same for every pharmacy

Totals only: no single sales, customers or patients ever leave a pharmacy's database.
"""
from __future__ import annotations

import hmac

from fastapi import APIRouter, Request

from ..auth import AuthError
from ..pharmacies import Directory
from . import Depends, json_body

router = APIRouter(prefix="/internal", tags=["internal"], include_in_schema=False)


def controller(request: Request) -> Directory:
    token = getattr(request.app.state, "control_token", None)
    directory = getattr(request.app.state, "directory", None)
    header = request.headers.get("Authorization", "")
    given = header[7:] if header.lower().startswith("bearer ") else ""
    if not token or directory is None or not hmac.compare_digest(given.encode(), token.encode()):
        raise AuthError("Only seer-control may do this.")
    return directory


@router.get("/pharmacies")
def list_pharmacies(d: Directory = Depends(controller)):
    return {"pharmacies": [d.public(r) for r in d.all()]}


@router.post("/pharmacies", status_code=201)
def create_pharmacy(data: dict = Depends(json_body), d: Directory = Depends(controller)):
    owner = data.get("owner") or {}
    return {"pharmacy": d.create(data.get("name", ""), owner.get("username", ""), owner.get("password", ""),
                                 owner.get("full_name"), data.get("code"))}


@router.post("/pharmacies/adopt", status_code=201)
def adopt_pharmacy(data: dict = Depends(json_body), d: Directory = Depends(controller)):
    return {"pharmacy": d.adopt(data.get("db_url_env", ""), data.get("code"), data.get("name"))}


@router.patch("/pharmacies/{code}")
def update_pharmacy(code: str, data: dict = Depends(json_body), d: Directory = Depends(controller)):
    row = d.public(d.require(code))
    if "name" in data:
        row = d.rename(code, data["name"])
    if "status" in data:
        row = d.set_status(code, data["status"])
    return {"pharmacy": row}


@router.post("/pharmacies/{code}/owner-password")
def owner_password(code: str, data: dict = Depends(json_body), d: Directory = Depends(controller)):
    return d.set_owner_password(code, str(data.get("password") or ""), data.get("username") or None)


@router.get("/pharmacies/{code}/stats")
def pharmacy_stats(code: str, d: Directory = Depends(controller)):
    row = d.require(code)
    return {"pharmacy": d.public(row), "stats": d.stats(code)}


@router.get("/stats")
def all_stats(d: Directory = Depends(controller)):
    out = []
    for row in d.all():
        item = {"pharmacy": d.public(row)}
        try:
            item["stats"] = d.stats(row["code"])
        except Exception as exc:  # one pharmacy's database being down must not hide the others
            item["error"] = getattr(exc, "message", None) or str(exc) or type(exc).__name__
        out.append(item)
    return {"pharmacies": out}
