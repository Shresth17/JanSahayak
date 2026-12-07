"""SQLite + NumPy cosine + Haversine repository for local development and tests."""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from jansahayak.media import haversine_meters
from jansahayak.schemas.triage import GeoMatchResult
from jansahayak.storage.base import compute_priority_score, cosine_similarity

_URGENCY_BASE_PRIORITY: dict[str, float] = {
    "P0": 10.0,
    "P1": 5.0,
    "P2": 2.0,
    "P3": 1.0,
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _parse_iso(val: str | None) -> datetime | None:
    if not val:
        return None
    dt = datetime.fromisoformat(val)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


class SQLiteCaseRepository:
    """Thread-safe SQLite implementation mirroring PostgreSQL pgvector + PostGIS semantics."""

    def __init__(self, db_path: str = "./data/jansahayak.db") -> None:
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.executescript(
                """
                PRAGMA foreign_keys = ON;
                CREATE TABLE IF NOT EXISTS master_cases (
                    case_id TEXT PRIMARY KEY,
                    department TEXT NOT NULL,
                    service TEXT NOT NULL,
                    issue_summary TEXT NOT NULL,
                    urgency TEXT NOT NULL,
                    sla_hours INTEGER NOT NULL,
                    status TEXT NOT NULL DEFAULT 'OPEN',
                    escalation_level INTEGER NOT NULL DEFAULT 0,
                    ward_or_gp TEXT,
                    lat REAL,
                    lon REAL,
                    embedding_json TEXT NOT NULL,
                    unique_reporter_count INTEGER NOT NULL DEFAULT 1,
                    base_priority REAL NOT NULL DEFAULT 1.0,
                    priority_score REAL NOT NULL DEFAULT 1.0,
                    assigned_queue TEXT,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    closed_at TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_mc_dept_svc ON master_cases (department, service);

                CREATE TABLE IF NOT EXISTS case_citizens (
                    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
                    citizen_hash TEXT NOT NULL,
                    first_reported_at TEXT NOT NULL,
                    last_reported_at TEXT NOT NULL,
                    report_count INTEGER NOT NULL DEFAULT 1,
                    PRIMARY KEY (case_id, citizen_hash)
                );

                CREATE TABLE IF NOT EXISTS p0_incidents (
                    p0_master_id TEXT PRIMARY KEY,
                    hazard_category TEXT NOT NULL,
                    desk_queue TEXT NOT NULL,
                    lat REAL NOT NULL,
                    lon REAL NOT NULL,
                    report_count INTEGER NOT NULL DEFAULT 1,
                    citizen_hashes_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS dm_audit_feed (
                    event_id TEXT PRIMARY KEY,
                    case_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS triage_corrections (
                    correction_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    stage TEXT NOT NULL,
                    original_json TEXT,
                    corrected_json TEXT NOT NULL,
                    notes TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_ledger (
                    entry_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    case_id TEXT,
                    node_name TEXT NOT NULL,
                    action TEXT NOT NULL,
                    details_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS dispatch_events (
                    dispatch_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    case_id TEXT NOT NULL,
                    queue_name TEXT NOT NULL,
                    is_p0 INTEGER NOT NULL DEFAULT 0,
                    receipt_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS agent_threads (
                    thread_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    interrupt_type TEXT,
                    master_case_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )

    def find_or_create_p0(
        self,
        citizen_hash: str,
        hazard_category: str,
        desk_queue: str,
        lat: float,
        lon: float,
        radius_m: float,
        window_hours: int,
    ) -> tuple[str, bool, int]:
        now = _utcnow()
        cutoff = now - timedelta(hours=window_hours)
        with self._lock, self._conn:
            rows = self._conn.execute(
                "SELECT * FROM p0_incidents WHERE hazard_category = ? ORDER BY created_at DESC",
                (hazard_category,),
            ).fetchall()
            for row in rows:
                created = _parse_iso(row["created_at"])
                if created and created >= cutoff:
                    dist = haversine_meters(lat, lon, row["lat"], row["lon"])
                    if dist <= radius_m:
                        hashes = json.loads(row["citizen_hashes_json"])
                        if citizen_hash not in hashes:
                            hashes.append(citizen_hash)
                        new_count = int(row["report_count"]) + 1
                        self._conn.execute(
                            """
                            UPDATE p0_incidents
                            SET report_count = ?, citizen_hashes_json = ?, updated_at = ?
                            WHERE p0_master_id = ?
                            """,
                            (new_count, json.dumps(hashes), _iso(now), row["p0_master_id"]),
                        )
                        return str(row["p0_master_id"]), True, new_count

            p0_id = f"P0-{uuid.uuid4().hex[:10].upper()}"
            self._conn.execute(
                """
                INSERT INTO p0_incidents (
                    p0_master_id, hazard_category, desk_queue, lat, lon,
                    report_count, citizen_hashes_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (p0_id, hazard_category, desk_queue, lat, lon, json.dumps([citizen_hash]), _iso(now), _iso(now)),
            )
            return p0_id, False, 1

    def search_geo_semantic(
        self,
        embedding: list[float],
        department: str,
        service: str,
        lat: float | None,
        lon: float | None,
        ward_or_gp: str | None,
        radius_m: float,
        window_days: int,
        active_gps_threshold: float,
        active_no_gps_threshold: float,
        closed_threshold: float,
    ) -> GeoMatchResult:
        has_gps = lat is not None and lon is not None
        cutoff = _utcnow() - timedelta(days=window_days)

        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM master_cases
                WHERE department = ? AND service = ?
                """,
                (department, service),
            ).fetchall()

        best_active: tuple[float, sqlite3.Row, float | None] | None = None
        best_closed: tuple[float, sqlite3.Row, float | None] | None = None

        for row in rows:
            created = _parse_iso(row["created_at"])
            closed = _parse_iso(row["closed_at"])
            ref_dt = closed if row["status"] == "CLOSED" and closed else created
            if ref_dt and ref_dt < cutoff:
                continue

            dist_m: float | None = None
            if has_gps:
                if row["lat"] is None or row["lon"] is None:
                    continue
                dist_m = haversine_meters(float(lat), float(lon), float(row["lat"]), float(row["lon"]))
                if dist_m > radius_m:
                    continue
            else:
                if not ward_or_gp or not row["ward_or_gp"]:
                    continue
                if ward_or_gp.strip().lower() != str(row["ward_or_gp"]).strip().lower():
                    continue

            vec = json.loads(row["embedding_json"])
            sim = cosine_similarity(embedding, vec)

            if row["status"] == "CLOSED":
                if best_closed is None or sim > best_closed[0]:
                    best_closed = (sim, row, dist_m)
            else:
                if best_active is None or sim > best_active[0]:
                    best_active = (sim, row, dist_m)

        active_thresh = active_gps_threshold if has_gps else active_no_gps_threshold
        if best_active and best_active[0] >= active_thresh:
            sim, row, dist_m = best_active
            return GeoMatchResult(
                match_status="ACTIVE_MATCH",
                matched_case_id=str(row["case_id"]),
                similarity_score=round(sim, 4),
                distance_m=round(dist_m, 2) if dist_m is not None else None,
                used_gps=has_gps,
                search_radius_m=radius_m if has_gps else None,
                matched_case_status=str(row["status"]),
            )

        if best_closed and best_closed[0] >= closed_threshold:
            sim, row, dist_m = best_closed
            return GeoMatchResult(
                match_status="CLOSED_RECURRENCE",
                matched_case_id=str(row["case_id"]),
                similarity_score=round(sim, 4),
                distance_m=round(dist_m, 2) if dist_m is not None else None,
                used_gps=has_gps,
                search_radius_m=radius_m if has_gps else None,
                matched_case_status=str(row["status"]),
            )

        return GeoMatchResult(
            match_status="NO_MATCH",
            similarity_score=round(best_active[0] if best_active else (best_closed[0] if best_closed else 0.0), 4),
            used_gps=has_gps,
            search_radius_m=radius_m if has_gps else None,
        )

    def _upsert_case_citizen(self, case_id: str, citizen_hash: str, now_iso: str) -> bool:
        existing = self._conn.execute(
            "SELECT report_count FROM case_citizens WHERE case_id = ? AND citizen_hash = ?",
            (case_id, citizen_hash),
        ).fetchone()
        if existing:
            self._conn.execute(
                """
                UPDATE case_citizens
                SET last_reported_at = ?, report_count = report_count + 1
                WHERE case_id = ? AND citizen_hash = ?
                """,
                (now_iso, case_id, citizen_hash),
            )
            return False
        self._conn.execute(
            """
            INSERT INTO case_citizens (case_id, citizen_hash, first_reported_at, last_reported_at, report_count)
            VALUES (?, ?, ?, ?, 1)
            """,
            (case_id, citizen_hash, now_iso, now_iso),
        )
        return True

    def fold_to_master_case(
        self,
        case_id: str,
        citizen_hash: str,
        alpha: float,
        cap: float,
    ) -> tuple[int, float]:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            is_new_citizen = self._upsert_case_citizen(case_id, citizen_hash, now_iso)
            row = self._conn.execute(
                "SELECT unique_reporter_count, base_priority FROM master_cases WHERE case_id = ?",
                (case_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")
            unique_count = int(row["unique_reporter_count"]) + (1 if is_new_citizen else 0)
            new_priority = compute_priority_score(float(row["base_priority"]), unique_count, alpha=alpha, cap=cap)
            self._conn.execute(
                """
                UPDATE master_cases
                SET unique_reporter_count = ?, priority_score = ?, updated_at = ?
                WHERE case_id = ?
                """,
                (unique_count, new_priority, now_iso, case_id),
            )
            return unique_count, new_priority

    def reopen_fake_closure(
        self,
        case_id: str,
        citizen_hash: str,
        reason: str,
        alpha: float,
        cap: float,
    ) -> tuple[int, float, int]:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            is_new_citizen = self._upsert_case_citizen(case_id, citizen_hash, now_iso)
            row = self._conn.execute(
                "SELECT unique_reporter_count, base_priority, escalation_level, department, service FROM master_cases WHERE case_id = ?",
                (case_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")
            unique_count = int(row["unique_reporter_count"]) + (1 if is_new_citizen else 0)
            new_priority = compute_priority_score(float(row["base_priority"]), unique_count, alpha=alpha, cap=cap)
            new_esc = max(2, int(row["escalation_level"]))
            self._conn.execute(
                """
                UPDATE master_cases
                SET status = 'REOPENED_L2', escalation_level = ?, unique_reporter_count = ?,
                    priority_score = ?, updated_at = ?, closed_at = NULL
                WHERE case_id = ?
                """,
                (new_esc, unique_count, new_priority, now_iso, case_id),
            )
            event_id = f"DMA-{uuid.uuid4().hex[:10].upper()}"
            self._conn.execute(
                """
                INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json, created_at)
                VALUES (?, ?, 'FAKE_CLOSURE_RECURRENCE', 'HIGH', ?, ?, ?)
                """,
                (
                    event_id,
                    case_id,
                    f"Case {case_id} ({row['department']}/{row['service']}) recurred within 30d after closure; escalated to L2.",
                    json.dumps({"citizen_hash": citizen_hash, "reason": reason, "escalation_level": new_esc}),
                    now_iso,
                ),
            )
            return unique_count, new_priority, new_esc

    def create_master_case(
        self,
        citizen_hash: str,
        department: str,
        service: str,
        issue_summary: str,
        urgency: str,
        sla_hours: int,
        ward_or_gp: str | None,
        lat: float | None,
        lon: float | None,
        embedding: list[float],
        metadata: dict[str, Any] | None = None,
    ) -> tuple[str, int, float]:
        now_iso = _iso(_utcnow()) or ""
        case_id = f"JS-{uuid.uuid4().hex[:10].upper()}"
        base_prio = _URGENCY_BASE_PRIORITY.get(urgency, 2.0)
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO master_cases (
                    case_id, department, service, issue_summary, urgency, sla_hours,
                    status, escalation_level, ward_or_gp, lat, lon, embedding_json,
                    unique_reporter_count, base_priority, priority_score, metadata_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', 0, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
                """,
                (
                    case_id,
                    department,
                    service,
                    issue_summary,
                    urgency,
                    sla_hours,
                    ward_or_gp,
                    lat,
                    lon,
                    json.dumps(embedding),
                    base_prio,
                    base_prio,
                    json.dumps(metadata or {}),
                    now_iso,
                    now_iso,
                ),
            )
            self._upsert_case_citizen(case_id, citizen_hash, now_iso)
        return case_id, 1, base_prio

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
    ) -> dict[str, Any] | None:
        now_iso = _iso(_utcnow()) or ""
        closed_at = now_iso if status == "CLOSED" else None
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None
            self._conn.execute(
                """
                UPDATE master_cases
                SET status = ?, updated_at = ?, closed_at = COALESCE(?, closed_at)
                WHERE case_id = ?
                """,
                (status, now_iso, closed_at, case_id),
            )
            if status != "CLOSED":
                self._conn.execute("UPDATE master_cases SET closed_at = NULL WHERE case_id = ?", (case_id,))
            self.append_audit_ledger(
                thread_id=f"official-{operator_id}",
                case_id=case_id,
                node_name="OFFICIAL_PORTAL",
                action=f"STATUS_UPDATED_{status}",
                details={"operator_id": operator_id, "notes": notes},
            )
        return self.get_case(case_id)

    def assign_case_queue(self, case_id: str, queue_name: str, sla_hours: int, escalation_level: int) -> None:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            self._conn.execute(
                """
                UPDATE master_cases
                SET assigned_queue = ?, sla_hours = ?, escalation_level = ?, updated_at = ?
                WHERE case_id = ?
                """,
                (queue_name, sla_hours, escalation_level, now_iso, case_id),
            )

    def log_triage_correction(
        self,
        thread_id: str,
        stage: str,
        original_json: dict[str, Any] | None,
        corrected_json: dict[str, Any],
        notes: str | None = None,
    ) -> str:
        corr_id = f"CORR-{uuid.uuid4().hex[:10].upper()}"
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO triage_corrections (correction_id, thread_id, stage, original_json, corrected_json, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    corr_id,
                    thread_id,
                    stage,
                    json.dumps(original_json) if original_json is not None else None,
                    json.dumps(corrected_json),
                    notes,
                    now_iso,
                ),
            )
        return corr_id

    def append_audit_ledger(
        self,
        thread_id: str,
        case_id: str | None,
        node_name: str,
        action: str,
        details: dict[str, Any] | None = None,
    ) -> str:
        entry_id = f"AUD-{uuid.uuid4().hex[:10].upper()}"
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO audit_ledger (entry_id, thread_id, case_id, node_name, action, details_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (entry_id, thread_id, case_id, node_name, action, json.dumps(details or {}), now_iso),
            )
        return entry_id

    def save_dispatch_event(
        self,
        dispatch_id: str,
        thread_id: str,
        case_id: str,
        queue_name: str,
        is_p0: bool,
        receipt: dict[str, Any],
    ) -> None:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO dispatch_events (dispatch_id, thread_id, case_id, queue_name, is_p0, receipt_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (dispatch_id, thread_id, case_id, queue_name, 1 if is_p0 else 0, json.dumps(receipt), now_iso),
            )

    def upsert_thread(
        self,
        thread_id: str,
        status: str,
        interrupt_type: str | None = None,
        master_case_id: str | None = None,
    ) -> None:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO agent_threads (thread_id, status, interrupt_type, master_case_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET
                    status = excluded.status,
                    interrupt_type = excluded.interrupt_type,
                    master_case_id = COALESCE(excluded.master_case_id, agent_threads.master_case_id),
                    updated_at = excluded.updated_at
                """,
                (thread_id, status, interrupt_type, master_case_id, now_iso, now_iso),
            )

    def list_threads(
        self,
        interrupt_types: tuple[str, ...] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        with self._lock:
            if interrupt_types:
                placeholders = ",".join("?" for _ in interrupt_types)
                rows = self._conn.execute(
                    f"SELECT * FROM agent_threads WHERE interrupt_type IN ({placeholders}) ORDER BY updated_at DESC LIMIT ?",
                    (*interrupt_types, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM agent_threads ORDER BY updated_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [dict(r) for r in rows]

    def _row_to_case(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "case_id": row["case_id"],
            "department": row["department"],
            "service": row["service"],
            "issue_summary": row["issue_summary"],
            "urgency": row["urgency"],
            "sla_hours": row["sla_hours"],
            "status": row["status"],
            "escalation_level": row["escalation_level"],
            "ward_or_gp": row["ward_or_gp"],
            "lat": row["lat"],
            "lon": row["lon"],
            "unique_reporter_count": row["unique_reporter_count"],
            "base_priority": row["base_priority"],
            "priority_score": row["priority_score"],
            "assigned_queue": row["assigned_queue"],
            "metadata": json.loads(row["metadata_json"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "closed_at": row["closed_at"],
        }

    def get_case(self, case_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            return self._row_to_case(row) if row else None

    def list_cases(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM master_cases ORDER BY priority_score DESC, updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [self._row_to_case(r) for r in rows]

    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM p0_incidents ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [
                {
                    "p0_master_id": r["p0_master_id"],
                    "hazard_category": r["hazard_category"],
                    "desk_queue": r["desk_queue"],
                    "lat": r["lat"],
                    "lon": r["lon"],
                    "report_count": r["report_count"],
                    "created_at": r["created_at"],
                    "updated_at": r["updated_at"],
                }
                for r in rows
            ]

    def list_dm_audit_feed(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM dm_audit_feed ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [
                {
                    "event_id": r["event_id"],
                    "case_id": r["case_id"],
                    "event_type": r["event_type"],
                    "severity": r["severity"],
                    "summary": r["summary"],
                    "payload": json.loads(r["payload_json"]),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def list_audit_ledger(self, thread_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        with self._lock:
            if thread_id:
                rows = self._conn.execute(
                    "SELECT * FROM audit_ledger WHERE thread_id = ? ORDER BY created_at ASC LIMIT ?",
                    (thread_id, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM audit_ledger ORDER BY created_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [
                {
                    "entry_id": r["entry_id"],
                    "thread_id": r["thread_id"],
                    "case_id": r["case_id"],
                    "node_name": r["node_name"],
                    "action": r["action"],
                    "details": json.loads(r["details_json"]),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def list_triage_corrections(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM triage_corrections ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [
                {
                    "correction_id": r["correction_id"],
                    "thread_id": r["thread_id"],
                    "stage": r["stage"],
                    "original_json": json.loads(r["original_json"]) if r["original_json"] else None,
                    "corrected_json": json.loads(r["corrected_json"]),
                    "notes": r["notes"],
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def get_dashboard_stats(self) -> dict[str, Any]:
        with self._lock:
            total_cases = self._conn.execute("SELECT COUNT(*) FROM master_cases").fetchone()[0]
            open_cases = self._conn.execute("SELECT COUNT(*) FROM master_cases WHERE status != 'CLOSED'").fetchone()[0]
            reopened_l2 = self._conn.execute("SELECT COUNT(*) FROM master_cases WHERE status = 'REOPENED_L2'").fetchone()[0]
            p0_count = self._conn.execute("SELECT COUNT(*) FROM p0_incidents").fetchone()[0]
            dispatches = self._conn.execute("SELECT COUNT(*) FROM dispatch_events").fetchone()[0]
            dept_rows = self._conn.execute(
                "SELECT department, COUNT(*) as cnt FROM master_cases GROUP BY department"
            ).fetchall()
            urgency_rows = self._conn.execute(
                "SELECT urgency, COUNT(*) as cnt FROM master_cases GROUP BY urgency"
            ).fetchall()

        return {
            "total_master_cases": total_cases,
            "active_master_cases": open_cases,
            "reopened_l2_cases": reopened_l2,
            "p0_incidents": p0_count,
            "total_dispatches": dispatches,
            "by_department": {r["department"]: r["cnt"] for r in dept_rows},
            "by_urgency": {r["urgency"]: r["cnt"] for r in urgency_rows},
        }
