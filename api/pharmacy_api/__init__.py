"""SEER Pharmacy API (FastAPI).

    uvicorn pharmacy_api.main:app --app-dir api      # or: python -m pharmacy_api serve
"""
from __future__ import annotations

from .bootstrap import ensure_owner_from_env

__all__ = ["create_app", "ensure_owner_from_env"]


def create_app(database_url: str | None = None, *, init: bool = True, directory=None, control_token: str | None = None):
    """Build the FastAPI app (see main.py). Kept here so `from pharmacy_api import create_app` works."""
    from .main import create_app as _create

    return _create(database_url, init=init, directory=directory, control_token=control_token)
