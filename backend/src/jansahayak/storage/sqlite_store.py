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
from jansahayak.privacy import mask_pii
from jansahayak.reports import LEGACY_DISPATCHES_SQL, historical_dispatch_report
from jansahayak.schemas.triage import GeoMatchResult
from jansahayak.urgency import normalize_initial_urgency_score
from jansahayak.storage.case_queue import read_case_page
from jansahayak.storage.base import (
    URGENCY_BASE_PRIORITY,
    URGENCY_DEFAULT_SCORE,
    URGENCY_MIN_SCORE,
    URGENCY_RANK,
    URGENCY_SLA_CAP,
    FoldResult,
    CASE_WITH_OPEN_REPORTS,
    OPEN_REPORT_FILTER,
    MasterAlreadyClosedError,
    PendingCaseReportsError,
    require_case_officer,
    apply_closure_verification_reset,
    apply_resolution_feedback,
    bump_urgency_tier_and_score,
    compute_effective_aging,
    compute_escalated_urgency,
    compute_priority_score,
    cosine_similarity,
    max_urgency,
    prepare_case_status_update,
    resolve_daily_increment,
    score_to_urgency_tier,
)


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
                    urgency_score REAL NOT NULL DEFAULT 45.0,
                    daily_urgency_escalation INTEGER NOT NULL DEFAULT 0,
                    daily_urgency_increment REAL NOT NULL DEFAULT 0.0,
                    escalation_reason TEXT,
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
                    aging_anchor_at TEXT,
                    work_started_at TEXT,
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

                CREATE TABLE IF NOT EXISTS case_reports (
                    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
                    report_id TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (case_id, report_id)
                );
                CREATE INDEX IF NOT EXISTS idx_case_reports_case ON case_reports(case_id, created_at);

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

                CREATE TABLE IF NOT EXISTS citizen_followups (
                    request_id TEXT PRIMARY KEY,
                    case_id TEXT NOT NULL,
                    requested_by TEXT NOT NULL,
                    operator_id TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    prompt_hi TEXT NOT NULL DEFAULT '',
                    requested_items_json TEXT NOT NULL DEFAULT '[]',
                    status TEXT NOT NULL DEFAULT 'PENDING',
                    citizen_reply_text TEXT,
                    citizen_attachments_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    fulfilled_at TEXT
                );

                CREATE INDEX IF NOT EXISTS idx_followups_case_id ON citizen_followups(case_id);
                """
            )
            # Keep column additions and history recovery atomic across worker startups.
            self._conn.execute("BEGIN IMMEDIATE")
            report_cols = {r["name"] for r in self._conn.execute("PRAGMA table_info(case_reports)")}
            for col in ("details", "closed_at", "closed_by"):
                if col not in report_cols:
                    self._conn.execute(f"ALTER TABLE case_reports ADD COLUMN {col} TEXT")
            if "details" not in report_cols:
                for row in self._conn.execute(LEGACY_DISPATCHES_SQL).fetchall():
                    report = historical_dispatch_report(row)
                    if report:
                        self._conn.execute("""
                            INSERT OR IGNORE INTO case_reports (case_id, report_id, summary, kind, created_at, details)
                            VALUES (?, ?, ?, ?, ?, ?)
                        """, report)
            if "closed_at" not in report_cols:
                self._conn.execute("""
                    UPDATE case_reports SET closed_at = (
                        SELECT COALESCE(m.closed_at, m.updated_at) FROM master_cases m
                        WHERE m.case_id = case_reports.case_id AND m.status = 'CLOSED'
                    ) WHERE kind <> 'original'
                """)
            existing_cols = {
                r["name"] for r in self._conn.execute("PRAGMA table_info(master_cases)").fetchall()
            }
            migrations = {
                "urgency_score": "ALTER TABLE master_cases ADD COLUMN urgency_score REAL NOT NULL DEFAULT 45.0",
                "daily_urgency_escalation": "ALTER TABLE master_cases ADD COLUMN daily_urgency_escalation INTEGER NOT NULL DEFAULT 0",
                "daily_urgency_increment": "ALTER TABLE master_cases ADD COLUMN daily_urgency_increment REAL NOT NULL DEFAULT 0.0",
                "escalation_reason": "ALTER TABLE master_cases ADD COLUMN escalation_reason TEXT",
                "aging_anchor_at": "ALTER TABLE master_cases ADD COLUMN aging_anchor_at TEXT",
                "work_started_at": "ALTER TABLE master_cases ADD COLUMN work_started_at TEXT",
            }
            for col, ddl in migrations.items():
                if col not in existing_cols:
                    self._conn.execute(ddl)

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
                        is_new_p0 = citizen_hash not in hashes
                        if is_new_p0:
                            hashes.append(citizen_hash)
                            new_count = len(hashes)
                            self._conn.execute(
                                """
                                UPDATE p0_incidents
                                SET report_count = ?, citizen_hashes_json = ?, updated_at = ?
                                WHERE p0_master_id = ?
                                """,
                                (new_count, json.dumps(hashes), _iso(now), row["p0_master_id"]),
                            )
                        else:
                            new_count = int(row["report_count"])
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

    def _record_case_report(self, case_id: str, report_id: str | None, summary: str | None, kind: str, now_iso: str, details: dict[str, Any] | None) -> None:
        masked, _ = mask_pii((summary or "").strip())
        self._conn.execute(
            "INSERT OR IGNORE INTO case_reports (case_id, report_id, summary, kind, created_at, details) VALUES (?, ?, ?, ?, ?, ?)",
            (case_id, report_id or uuid.uuid4().hex, masked, kind, now_iso, json.dumps(details) if details else None),
        )

    def _require_reports_closed(self, case_id: str) -> None:
        pending = self._conn.execute(
            f"SELECT 1 FROM case_reports WHERE case_id = ? AND {OPEN_REPORT_FILTER} LIMIT 1", (case_id,)
        ).fetchone()
        if pending:
            raise PendingCaseReportsError(case_id)

    def close_case_report(self, case_id: str, report_id: str, operator_id: str, actor_role: str) -> bool:
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            master = self._conn.execute("SELECT status, metadata_json FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not master:
                return False
            require_case_officer(master["status"], json.loads(master["metadata_json"] or "{}"), actor_role)
            result = self._conn.execute("""
                UPDATE case_reports SET closed_by = CASE WHEN closed_at IS NULL THEN ? ELSE closed_by END,
                    closed_at = COALESCE(closed_at, ?)
                WHERE case_id = ? AND report_id = ? AND kind <> 'original'
            """, (operator_id, _iso(_utcnow()), case_id, report_id))
            return result.rowcount == 1

    def case_dispatch_threads(self, case_id: str) -> list[str]:
        with self._lock:
            rows = self._conn.execute("SELECT DISTINCT thread_id FROM dispatch_events WHERE case_id = ?", (case_id,))
            return [r["thread_id"] for r in rows]

    def list_case_reports(self, case_id: str) -> list[dict[str, Any]] | None:
        with self._lock:
            case = self._conn.execute("SELECT issue_summary, created_at FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not case:
                return None
            rows = self._conn.execute(
                "SELECT report_id, summary, kind, created_at, details, closed_at, closed_by FROM case_reports WHERE case_id = ? ORDER BY CASE WHEN kind = 'original' THEN 0 ELSE 1 END, created_at, report_id", (case_id,)
            ).fetchall()
        reports = [dict(row) for row in rows]
        for report in reports:
            report["details"] = json.loads(report["details"]) if report["details"] else None
        if not any(row["kind"] == "original" for row in reports):
            reports.insert(0, {"report_id": None, "details": None, "closed_at": None, "closed_by": None, "summary": mask_pii(str(case["issue_summary"]))[0], "kind": "original", "created_at": case["created_at"]})
        return reports

    def fold_to_master_case(
        self,
        case_id: str,
        citizen_hash: str,
        alpha: float,
        cap: float,
        incoming_urgency: str | None = None,
        incoming_urgency_score: float | None = None,
        p2_threshold: int = 2,
        p1_threshold: int = 3,
        p0_threshold: int = 5,
        report_id: str | None = None,
        report_summary: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> FoldResult:
        now = _utcnow()
        now_iso = _iso(now) or ""
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            master = self._conn.execute("SELECT status FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not master:
                raise KeyError(case_id)
            if master["status"] == "CLOSED":
                raise MasterAlreadyClosedError(case_id)
            is_new_citizen = self._upsert_case_citizen(case_id, citizen_hash, now_iso)
            self._record_case_report(case_id, report_id, report_summary, "merged", now_iso, report_details)
            row = self._conn.execute(
                """
                SELECT unique_reporter_count, base_priority, priority_score, urgency, urgency_score,
                       daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                       sla_hours, escalation_level, status, aging_anchor_at, created_at
                FROM master_cases WHERE case_id = ?
                """,
                (case_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")

            old_urgency = str(row["urgency"])
            old_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(old_urgency, 45.0))
            old_sla = int(row["sla_hours"])
            old_count = int(row["unique_reporter_count"])
            old_prio = float(row["priority_score"])
            esc_level = int(row["escalation_level"])
            daily_esc = bool(row["daily_urgency_escalation"])
            daily_inc = float(row["daily_urgency_increment"] or 0.0)
            esc_reason = row["escalation_reason"]

            if not is_new_citizen:
                return FoldResult(
                    unique_reporter_count=old_count,
                    priority_score=old_prio,
                    urgency=old_urgency,
                    urgency_score=round(min(100.0, old_score), 2),
                    sla_hours=old_sla,
                    is_new_citizen=False,
                    urgency_escalated=False,
                    escalation_level=esc_level,
                    daily_urgency_escalation=daily_esc,
                    daily_urgency_increment=daily_inc,
                    escalation_reason=esc_reason,
                )

            unique_count = old_count + 1
            merged_urgency = max_urgency(old_urgency, incoming_urgency)
            corroborated_urgency = compute_escalated_urgency(
                merged_urgency,
                unique_count,
                p2_threshold=p2_threshold,
                p1_threshold=p1_threshold,
                p0_threshold=p0_threshold,
            )
            # Corroboration adds +5 points (out of 100) per new unique citizen, bounded by incoming & tier floor
            candidate_score = max(old_score + 5.0, float(incoming_urgency_score or 0.0), URGENCY_MIN_SCORE.get(corroborated_urgency, 1.0))
            new_score = min(100.0, round(candidate_score, 2))
            new_urgency = max_urgency(corroborated_urgency, score_to_urgency_tier(new_score))

            urgency_escalated = (
                URGENCY_RANK.get(new_urgency, 0) > URGENCY_RANK.get(old_urgency, 0)
                or new_score > old_score
            )
            base_prio = max(float(row["base_priority"]), URGENCY_BASE_PRIORITY.get(new_urgency, 2.0))
            new_priority = compute_priority_score(base_prio, unique_count, alpha=alpha, cap=cap)
            new_sla = min(old_sla, URGENCY_SLA_CAP.get(new_urgency, old_sla))

            self._conn.execute(
                """
                UPDATE master_cases
                SET unique_reporter_count = ?, base_priority = ?, priority_score = ?,
                    urgency = ?, urgency_score = ?, sla_hours = ?, updated_at = ?
                WHERE case_id = ?
                """,
                (unique_count, base_prio, new_priority, new_urgency, new_score, new_sla, now_iso, case_id),
            )
            return FoldResult(
                unique_reporter_count=unique_count,
                priority_score=new_priority,
                urgency=new_urgency,
                urgency_score=new_score,
                sla_hours=new_sla,
                is_new_citizen=True,
                urgency_escalated=urgency_escalated,
                escalation_level=esc_level,
                daily_urgency_escalation=daily_esc,
                daily_urgency_increment=daily_inc,
                escalation_reason=esc_reason,
            )

    def reopen_fake_closure(
        self,
        case_id: str,
        citizen_hash: str,
        reason: str,
        alpha: float,
        cap: float,
        incoming_urgency: str | None = None,
        incoming_urgency_score: float | None = None,
        p2_threshold: int = 2,
        p1_threshold: int = 3,
        p0_threshold: int = 5,
        report_id: str | None = None,
        report_summary: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> FoldResult:
        now = _utcnow()
        now_iso = _iso(now) or ""
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            master = self._conn.execute("SELECT status FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not master:
                raise KeyError(case_id)
            is_new_citizen = self._upsert_case_citizen(case_id, citizen_hash, now_iso)
            self._record_case_report(case_id, report_id, report_summary, "recurrence", now_iso, report_details)
            row = self._conn.execute(
                """
                SELECT unique_reporter_count, base_priority, priority_score, urgency, urgency_score,
                       daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                       sla_hours, escalation_level, department, service
                FROM master_cases WHERE case_id = ?
                """,
                (case_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")

            old_urgency = str(row["urgency"])
            old_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(old_urgency, 45.0))
            old_sla = int(row["sla_hours"])
            old_count = int(row["unique_reporter_count"])
            new_esc = max(2, int(row["escalation_level"]))
            daily_esc = bool(row["daily_urgency_escalation"])
            daily_inc = float(row["daily_urgency_increment"] or 0.0)
            esc_reason = row["escalation_reason"]

            if is_new_citizen:
                unique_count = old_count + 1
                merged_urgency = max_urgency(old_urgency, incoming_urgency)
                corroborated_urgency = compute_escalated_urgency(
                    merged_urgency,
                    unique_count,
                    p2_threshold=p2_threshold,
                    p1_threshold=p1_threshold,
                    p0_threshold=p0_threshold,
                )
                candidate_score = max(old_score + 5.0, float(incoming_urgency_score or 0.0), URGENCY_MIN_SCORE.get(corroborated_urgency, 1.0))
                new_score = min(100.0, round(candidate_score, 2))
                new_urgency = max_urgency(corroborated_urgency, score_to_urgency_tier(new_score))
                urgency_escalated = (
                    URGENCY_RANK.get(new_urgency, 0) > URGENCY_RANK.get(old_urgency, 0)
                    or new_score > old_score
                )
                base_prio = max(float(row["base_priority"]), URGENCY_BASE_PRIORITY.get(new_urgency, 2.0))
                new_priority = compute_priority_score(base_prio, unique_count, alpha=alpha, cap=cap)
                new_sla = min(old_sla, URGENCY_SLA_CAP.get(new_urgency, old_sla), 12)
            else:
                unique_count = old_count
                new_urgency = old_urgency
                new_score = round(min(100.0, old_score), 2)
                urgency_escalated = False
                base_prio = float(row["base_priority"])
                new_priority = float(row["priority_score"])
                new_sla = min(old_sla, 12)

            self._conn.execute(
                """
                UPDATE master_cases
                SET status = 'REOPENED_L2', escalation_level = ?, unique_reporter_count = ?,
                    base_priority = ?, priority_score = ?, urgency = ?, urgency_score = ?, sla_hours = ?,
                    aging_anchor_at = ?, work_started_at = NULL, updated_at = ?, closed_at = NULL
                WHERE case_id = ?
                """,
                (new_esc, unique_count, base_prio, new_priority, new_urgency, new_score, new_sla, now_iso, now_iso, case_id),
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
            return FoldResult(
                unique_reporter_count=unique_count,
                priority_score=new_priority,
                urgency=new_urgency,
                urgency_score=new_score,
                sla_hours=new_sla,
                is_new_citizen=is_new_citizen,
                urgency_escalated=urgency_escalated,
                escalation_level=new_esc,
                daily_urgency_escalation=daily_esc,
                daily_urgency_increment=daily_inc,
                escalation_reason=esc_reason,
            )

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
        urgency_score: float | None = None,
        daily_urgency_escalation: bool = False,
        daily_urgency_increment: float = 0.0,
        escalation_reason: str | None = None,
        metadata: dict[str, Any] | None = None,
        report_id: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> tuple[str, int, float, float]:
        now_iso = _iso(_utcnow()) or ""
        case_id = f"JS-{uuid.uuid4().hex[:10].upper()}"
        score = normalize_initial_urgency_score(
            urgency, float(urgency_score if urgency_score is not None else URGENCY_DEFAULT_SCORE.get(urgency, 45.0))
        )
        eff_urgency = max_urgency(urgency, score_to_urgency_tier(score))
        base_prio = URGENCY_BASE_PRIORITY.get(eff_urgency, 2.0)
        inc = resolve_daily_increment(daily_urgency_escalation, daily_urgency_increment)
        effective_reason = escalation_reason or (
            None
            if daily_urgency_escalation
            else "Default anti-starvation daily aging (+1.0/day while unseen)."
        )
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO master_cases (
                    case_id, department, service, issue_summary, urgency, urgency_score,
                    daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                    sla_hours, status, escalation_level, ward_or_gp, lat, lon, embedding_json,
                    unique_reporter_count, base_priority, priority_score, metadata_json,
                    aging_anchor_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', 0, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
                """,
                (
                    case_id,
                    department,
                    service,
                    issue_summary,
                    eff_urgency,
                    score,
                    1 if daily_urgency_escalation else 0,
                    inc,
                    effective_reason,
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
                    now_iso,
                ),
            )
            self._upsert_case_citizen(case_id, citizen_hash, now_iso)
            self._record_case_report(case_id, report_id, issue_summary, "original", now_iso, report_details)
        return case_id, 1, base_prio, score

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
        actor_role: str = "DEPARTMENT_OFFICER",
    ) -> dict[str, Any] | None:
        now = _utcnow()
        now_iso = _iso(now) or ""
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None

            old_status = str(row["status"])
            anchor = _parse_iso(row["aging_anchor_at"] or row["created_at"])
            stored_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(str(row["urgency"]), 45.0))
            eff_score, eff_urgency, _, _ = compute_effective_aging(
                stored_score=stored_score,
                stored_urgency=str(row["urgency"]),
                status=old_status,
                daily_escalation=bool(row["daily_urgency_escalation"]),
                daily_increment=float(row["daily_urgency_increment"] or 0.0),
                aging_anchor_at=anchor,
                now=now,
            )

            meta = json.loads(row["metadata_json"] or "{}")
            effective_status, next_esc, next_queue, meta, dm_event = prepare_case_status_update(
                case_id=case_id,
                department=str(row["department"]),
                old_status=old_status,
                requested_status=status,
                current_escalation=int(row["escalation_level"] or 0),
                current_queue=row["assigned_queue"],
                meta=meta,
                operator_id=operator_id,
                actor_role=actor_role,
                notes=notes,
                now_iso=now_iso,
            )

            closed_at = now_iso if effective_status == "CLOSED" else None
            if effective_status == "CLOSED":
                self._require_reports_closed(case_id)

            if effective_status in ("IN_PROGRESS", "CLOSED"):
                work_started_at = row["work_started_at"] or now_iso
                new_anchor = row["aging_anchor_at"] or row["created_at"]
            elif effective_status == "ESCALATED_DM":
                work_started_at = row["work_started_at"] or (now_iso if meta.get("dm_review_status") == "UNDER_REVIEW" else None)
                new_anchor = now_iso
            else:
                work_started_at = None
                new_anchor = now_iso

            self._conn.execute(
                """
                UPDATE master_cases
                SET status = ?, escalation_level = ?, assigned_queue = ?, urgency = ?, urgency_score = ?,
                    work_started_at = ?, aging_anchor_at = ?,
                    metadata_json = ?, updated_at = ?, closed_at = ?
                WHERE case_id = ?
                """,
                (
                    effective_status,
                    next_esc,
                    next_queue,
                    eff_urgency,
                    eff_score,
                    work_started_at,
                    new_anchor,
                    json.dumps(meta),
                    now_iso,
                    closed_at,
                    case_id,
                ),
            )
            if dm_event:
                ev_type, ev_sev, ev_sum, ev_pay = dm_event
                self._conn.execute(
                    """
                    INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (f"DMA-{uuid.uuid4().hex[:10].upper()}", case_id, ev_type, ev_sev, ev_sum, json.dumps(ev_pay), now_iso),
                )
            self.append_audit_ledger(
                thread_id=f"official-{operator_id}",
                case_id=case_id,
                node_name="DM_PORTAL" if actor_role.upper() == "DM" else "OFFICIAL_PORTAL",
                action=f"STATUS_UPDATED_{effective_status}",
                details={"operator_id": operator_id, "actor_role": actor_role, "notes": notes, "urgency_score": eff_score},
            )
        return self.get_case(case_id)

    def add_officer_note(
        self,
        case_id: str,
        operator_id: str,
        note: str,
        actor_role: str = "DEPARTMENT_OFFICER",
    ) -> dict[str, Any] | None:
        now_iso = _iso(_utcnow()) or ""
        cleaned = note.strip()
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None
            meta = json.loads(row["metadata_json"] or "{}")
            is_dm_locked = (
                str(row["status"]) == "ESCALATED_DM"
                or bool(meta.get("escalated_to_dm"))
                or bool(meta.get("dm_closed"))
                or bool(meta.get("reopen_locked"))
            )
            if is_dm_locked and actor_role.upper() != "DM":
                raise PermissionError(
                    "Case is under District Magistrate (DM) control; department officers cannot add notes."
                )
            officer_notes = list(meta.get("officer_notes") or [])
            note_entry = {
                "note_id": f"NOTE-{uuid.uuid4().hex[:8].upper()}",
                "operator_id": operator_id,
                "role": "DM" if actor_role.upper() == "DM" else "DEPARTMENT_OFFICER",
                "note": cleaned,
                "status": str(row["status"]),
                "created_at": now_iso,
            }
            officer_notes.append(note_entry)
            meta["officer_notes"] = officer_notes
            self._conn.execute(
                "UPDATE master_cases SET metadata_json = ?, updated_at = ? WHERE case_id = ?",
                (json.dumps(meta), now_iso, case_id),
            )
            self.append_audit_ledger(
                thread_id=f"official-{operator_id}",
                case_id=case_id,
                node_name="DM_PORTAL" if actor_role.upper() == "DM" else "OFFICIAL_PORTAL",
                action="OFFICER_NOTE_SAVED",
                details={"operator_id": operator_id, "actor_role": actor_role, "note": cleaned},
            )
        return self.get_case(case_id)

    def save_resolution_report(
        self,
        case_id: str,
        operator_id: str,
        resolution_notes: str,
        report_en: str,
        report_hi: str,
    ) -> dict[str, Any] | None:
        now_iso = _iso(_utcnow()) or ""
        with self._lock, self._conn:
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None
            meta = json.loads(row["metadata_json"] or "{}")
            meta["resolution_notes"] = resolution_notes
            round_num = max(1, int((meta.get("citizen_verification") or {}).get("round") or 1))
            meta["resolution_report"] = {
                "report_en": report_en,
                "report_hi": report_hi,
                "resolution_notes": resolution_notes,
                "operator_id": operator_id,
                "round": round_num,
                "generated_at": now_iso,
            }
            self._conn.execute(
                "UPDATE master_cases SET metadata_json = ?, updated_at = ? WHERE case_id = ?",
                (json.dumps(meta), now_iso, case_id),
            )
            self.append_audit_ledger(
                thread_id=f"resolution-{operator_id}",
                case_id=case_id,
                node_name="RESOLUTION_AGENT",
                action="RESOLUTION_REPORT_GENERATED",
                details={"operator_id": operator_id, "report_en": report_en, "round": round_num},
            )
        return self.get_case(case_id)

    def record_citizen_resolution_feedback(
        self,
        case_id: str,
        decision: str,
        comment: str | None = None,
        citizen_id: str | None = None,
    ) -> dict[str, Any] | None:
        now = _utcnow()
        now_iso = _iso(now) or ""
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")
            row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None

            stored_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(str(row["urgency"]), 45.0))
            eff_score, eff_urgency, _, _ = compute_effective_aging(
                stored_score=stored_score,
                stored_urgency=str(row["urgency"]),
                status=str(row["status"]),
                daily_escalation=bool(row["daily_urgency_escalation"]),
                daily_increment=float(row["daily_urgency_increment"] or 0.0),
                aging_anchor_at=_parse_iso(row["aging_anchor_at"] or row["created_at"]),
                now=now,
            )
            meta = json.loads(row["metadata_json"] or "{}")
            meta, next_status, next_esc, v_status, audit_action, escalated_to_dm = apply_resolution_feedback(
                meta=meta,
                current_escalation=int(row["escalation_level"] or 0),
                current_queue=row["assigned_queue"],
                decision=decision,
                comment=comment,
                citizen_id=citizen_id,
                now_iso=now_iso,
            )
            if next_status == "CLOSED":
                self._require_reports_closed(case_id)

            next_queue = row["assigned_queue"]
            next_sla = int(row["sla_hours"] or 48)
            if decision == "REOPEN":
                closed_at = None
                work_started_at = None
                new_anchor = now_iso
                if escalated_to_dm:
                    eff_score, eff_urgency = bump_urgency_tier_and_score(
                        eff_score,
                        eff_urgency,
                        min_tier="P0",
                        min_boost=15.0,
                    )
                    next_sla = min(next_sla, 6)
                    next_queue = "DM_ESCALATION_DESK"
                    self._conn.execute(
                        """
                        INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json, created_at)
                        VALUES (?, ?, 'REPEAT_NEGATIVE_FEEDBACK_DM_ESCALATION', 'CRITICAL', ?, ?, ?)
                        """,
                        (
                            f"DMA-{uuid.uuid4().hex[:10].upper()}",
                            case_id,
                            f"Case {case_id} ({row['department']}) escalated to DM after 2nd citizen negative feedback.",
                            json.dumps(
                                {
                                    "comment": comment,
                                    "reopen_count": meta["citizen_verification"]["reopen_count"],
                                    "previous_resolver": meta["citizen_verification"].get("resolved_by_operator_id"),
                                }
                            ),
                            now_iso,
                        ),
                    )
                else:
                    eff_score, eff_urgency = bump_urgency_tier_and_score(
                        eff_score,
                        eff_urgency,
                        min_tier="P1",
                        min_boost=15.0,
                    )
                    next_sla = min(next_sla, 12)
            else:
                closed_at = row["closed_at"] or now_iso
                work_started_at = row["work_started_at"] or now_iso
                new_anchor = row["aging_anchor_at"] or row["created_at"]

            self._conn.execute(
                """
                UPDATE master_cases
                SET status = ?, escalation_level = ?, assigned_queue = ?, sla_hours = ?,
                    urgency = ?, urgency_score = ?,
                    work_started_at = ?, aging_anchor_at = ?,
                    metadata_json = ?, updated_at = ?, closed_at = ?
                WHERE case_id = ?
                """,
                (
                    next_status,
                    next_esc,
                    next_queue,
                    next_sla,
                    eff_urgency,
                    eff_score,
                    work_started_at,
                    new_anchor,
                    json.dumps(meta),
                    now_iso,
                    closed_at,
                    case_id,
                ),
            )
            self.append_audit_ledger(
                thread_id=f"citizen-feedback-{case_id}",
                case_id=case_id,
                node_name="CITIZEN_PORTAL",
                action=audit_action,
                details={
                    "decision": decision,
                    "verification_status": v_status,
                    "escalated_to_dm": escalated_to_dm,
                    "routed_to_operator": meta["citizen_verification"].get("routed_to_operator"),
                    "comment": comment,
                    "citizen_id": citizen_id,
                },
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
        report_id: str | None = None,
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
            if report_id:
                self._conn.execute("""
                    UPDATE case_reports SET details = json_set(COALESCE(details, '{}'), '$.ticket_id', ?, '$.queue', ?)
                    WHERE case_id = ? AND report_id = ? AND json_extract(details, '$.ticket_id') IS NULL
                """, (receipt["ticket_id"], queue_name, case_id, report_id))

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

    def _row_to_case(self, row: sqlite3.Row, rank: int | None = None, as_of: datetime | None = None) -> dict[str, Any]:
        stored_urgency = str(row["urgency"])
        stored_score = float(row["urgency_score"] if row["urgency_score"] is not None else URGENCY_DEFAULT_SCORE.get(stored_urgency, 45.0))
        daily_esc = bool(row["daily_urgency_escalation"])
        daily_inc = resolve_daily_increment(daily_esc, float(row["daily_urgency_increment"] or 0.0))
        anchor = _parse_iso(row["aging_anchor_at"] or row["created_at"])

        eff_score, eff_urgency, days_unseen, daily_added = compute_effective_aging(
            stored_score=stored_score,
            stored_urgency=stored_urgency,
            status=str(row["status"]),
            daily_escalation=daily_esc,
            daily_increment=daily_inc,
            aging_anchor_at=anchor,
            now=as_of,
        )

        item = {
            "case_id": row["case_id"],
            "department": row["department"],
            "service": row["service"],
            "issue_summary": row["issue_summary"],
            "urgency": eff_urgency,
            "urgency_rank": URGENCY_RANK.get(eff_urgency, 0),
            "urgency_score": eff_score,
            "base_urgency_score": round(stored_score, 2),
            "daily_urgency_escalation": daily_esc,
            "daily_urgency_increment": daily_inc,
            "anti_starvation_default": not daily_esc,
            "escalation_reason": row["escalation_reason"],
            "days_unseen": days_unseen,
            "daily_urgency_added": daily_added,
            "sla_hours": row["sla_hours"],
            "status": row["status"],
            "escalation_level": row["escalation_level"],
            "ward_or_gp": row["ward_or_gp"],
            "lat": row["lat"],
            "lon": row["lon"],
            "open_report_count": row["open_report_count"],
            "unique_reporter_count": row["unique_reporter_count"],
            "base_priority": row["base_priority"],
            "priority_score": row["priority_score"],
            "assigned_queue": row["assigned_queue"],
            "metadata": json.loads(row["metadata_json"]),
            "followups": self._list_followups_unlocked(str(row["case_id"])),
            "work_started_at": row["work_started_at"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "closed_at": row["closed_at"],
        }
        if rank is not None:
            item["rank"] = rank
        return item

    def _row_to_followup(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "request_id": r["request_id"],
            "case_id": r["case_id"],
            "requested_by": r["requested_by"],
            "operator_id": r["operator_id"],
            "prompt": r["prompt"],
            "prompt_hi": r["prompt_hi"] or r["prompt"],
            "requested_items": json.loads(r["requested_items_json"] or "[]"),
            "status": r["status"],
            "citizen_reply_text": r["citizen_reply_text"],
            "citizen_attachments": json.loads(r["citizen_attachments_json"] or "[]"),
            "created_at": r["created_at"],
            "fulfilled_at": r["fulfilled_at"],
        }

    def _list_followups_unlocked(self, case_id: str) -> list[dict[str, Any]]:
        rows = self._conn.execute(
            "SELECT * FROM citizen_followups WHERE case_id = ? ORDER BY created_at ASC",
            (case_id,),
        ).fetchall()
        return [self._row_to_followup(r) for r in rows]

    def list_case_followups(self, case_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return self._list_followups_unlocked(case_id)

    def create_followup_request(
        self,
        case_id: str,
        requested_by: str,
        operator_id: str,
        prompt: str,
        prompt_hi: str = "",
        requested_items: list[str] | None = None,
    ) -> dict[str, Any] | None:
        now_iso = _iso(_utcnow()) or ""
        req_id = f"REQ-{uuid.uuid4().hex[:10].upper()}"
        with self._lock, self._conn:
            row = self._conn.execute("SELECT case_id FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not row:
                return None
            self._conn.execute(
                """
                INSERT INTO citizen_followups (
                    request_id, case_id, requested_by, operator_id,
                    prompt, prompt_hi, requested_items_json, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
                """,
                (
                    req_id,
                    case_id,
                    requested_by,
                    operator_id,
                    prompt,
                    prompt_hi or prompt,
                    json.dumps(requested_items or []),
                    now_iso,
                ),
            )
            self._conn.execute(
                "UPDATE master_cases SET updated_at = ? WHERE case_id = ?",
                (now_iso, case_id),
            )
            self.append_audit_ledger(
                thread_id=f"followup-{operator_id}",
                case_id=case_id,
                node_name="OFFICIAL_PORTAL" if requested_by == "official" else "AGENT_AUDITOR",
                action="FOLLOWUP_REQUESTED",
                details={
                    "request_id": req_id,
                    "requested_by": requested_by,
                    "operator_id": operator_id,
                    "prompt": prompt,
                    "requested_items": requested_items or [],
                },
            )
            created = self._conn.execute(
                "SELECT * FROM citizen_followups WHERE request_id = ?", (req_id,)
            ).fetchone()
            return self._row_to_followup(created) if created else None

    def fulfill_followup_request(
        self,
        case_id: str,
        citizen_text: str | None,
        attachments: list[dict[str, Any]] | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any] | None:
        now_iso = _iso(_utcnow()) or ""
        att_list = list(attachments or [])
        with self._lock, self._conn:
            case_row = self._conn.execute("SELECT * FROM master_cases WHERE case_id = ?", (case_id,)).fetchone()
            if not case_row:
                return None

            target_row = None
            if request_id:
                target_row = self._conn.execute(
                    "SELECT * FROM citizen_followups WHERE request_id = ? AND case_id = ?",
                    (request_id, case_id),
                ).fetchone()
            if not target_row:
                target_row = self._conn.execute(
                    "SELECT * FROM citizen_followups WHERE case_id = ? AND status = 'PENDING' ORDER BY created_at DESC LIMIT 1",
                    (case_id,),
                ).fetchone()

            if target_row:
                self._conn.execute(
                    """
                    UPDATE citizen_followups
                    SET status = 'FULFILLED',
                        citizen_reply_text = ?,
                        citizen_attachments_json = ?,
                        fulfilled_at = ?
                    WHERE request_id = ?
                    """,
                    (citizen_text or "", json.dumps(att_list), now_iso, target_row["request_id"]),
                )
                req_id = str(target_row["request_id"])
            else:
                req_id = f"REQ-{uuid.uuid4().hex[:10].upper()}"
                self._conn.execute(
                    """
                    INSERT INTO citizen_followups (
                        request_id, case_id, requested_by, operator_id,
                        prompt, prompt_hi, requested_items_json, status,
                        citizen_reply_text, citizen_attachments_json, created_at, fulfilled_at
                    ) VALUES (?, ?, 'citizen', 'citizen', 'Additional details submitted', 'अतिरिक्त जानकारी प्रदान की गई', '[]', 'FULFILLED', ?, ?, ?, ?)
                    """,
                    (req_id, case_id, citizen_text or "", json.dumps(att_list), now_iso, now_iso),
                )

            meta = json.loads(case_row["metadata_json"] or "{}")
            notes = list(meta.get("followup_responses") or [])
            notes.append(
                {
                    "request_id": req_id,
                    "citizen_reply_text": citizen_text or "",
                    "attachments": att_list,
                    "submitted_at": now_iso,
                }
            )
            meta["followup_responses"] = notes
            summary = str(case_row["issue_summary"] or "")
            if citizen_text:
                addition = f" [Citizen Follow-up]: {citizen_text.strip()}"
                if addition.strip() not in summary:
                    summary = f"{summary}{addition}"[:1000]
            self._conn.execute(
                """
                UPDATE master_cases
                SET issue_summary = ?, metadata_json = ?, updated_at = ?
                WHERE case_id = ?
                """,
                (summary, json.dumps(meta), now_iso, case_id),
            )
            self.append_audit_ledger(
                thread_id=f"citizen-followup-{req_id}",
                case_id=case_id,
                node_name="CITIZEN_PORTAL",
                action="FOLLOWUP_SUBMITTED",
                details={"request_id": req_id, "attachments_count": len(att_list)},
            )
            updated = self._conn.execute(
                "SELECT * FROM citizen_followups WHERE request_id = ?", (req_id,)
            ).fetchone()
            return self._row_to_followup(updated) if updated else None

    def get_case(self, case_id: str, as_of: datetime | None = None) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(CASE_WITH_OPEN_REPORTS + " WHERE case_id = ?", (case_id,)).fetchone()
            return self._row_to_case(row, as_of=as_of) if row else None

    def list_case_page(
        self, *, page: int = 1, limit: int = 20, department: str | None = None,
        status: str | None = None, search: str | None = None, as_of: datetime | None = None,
        summary_only: bool = False,
    ) -> dict[str, Any]:
        with self._lock, self._conn:
            self._conn.execute("BEGIN")
            cur = self._conn.cursor()
            return read_case_page(
                cur, postgres=False, hydrate=self._row_to_case, page=page, limit=limit,
                department=department, status=status, search=search, as_of=as_of, summary_only=summary_only,
            )

    def list_cases(self, limit: int = 100, as_of: datetime | None = None) -> list[dict[str, Any]]:
        return self.list_case_page(limit=limit, as_of=as_of)["cases"] if limit > 0 else []

    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM p0_incidents ORDER BY report_count DESC, updated_at DESC LIMIT ?",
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
            dm_escalated = self._conn.execute("SELECT COUNT(*) FROM master_cases WHERE status = 'ESCALATED_DM'").fetchone()[0]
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
            "reopened_l2_cases": reopened_l2 + dm_escalated,
            "dm_escalated_cases": dm_escalated,
            "p0_incidents": p0_count,
            "total_dispatches": dispatches,
            "by_department": {r["department"]: r["cnt"] for r in dept_rows},
            "by_urgency": {r["urgency"]: r["cnt"] for r in urgency_rows},
        }
