"""WSGI entry point: gunicorn wsgi:app   (Windows: waitress-serve --port 8000 wsgi:app)"""
from pharmacy_api import create_app

app = create_app()
