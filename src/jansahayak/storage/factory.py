"""Storage factory selecting SQLite or PostgreSQL repository from Settings."""

from __future__ import annotations

from jansahayak.config import Settings
from jansahayak.storage.base import CaseRepository
from jansahayak.storage.postgres_store import PostgresCaseRepository
from jansahayak.storage.sqlite_store import SQLiteCaseRepository


def build_repository(settings: Settings) -> CaseRepository:
    if settings.db_backend == "postgres":
        return PostgresCaseRepository(settings.database_url)
    return SQLiteCaseRepository(settings.sqlite_db_path)
