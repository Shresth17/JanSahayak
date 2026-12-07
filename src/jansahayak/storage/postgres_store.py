"""PostgreSQL + pgvector + PostGIS repository implementation for production."""

from __future__ import annotations

import json
import uuid
from typing import Any

import psycopg2
import psycopg2.extras

from jansahayak.schemas.triage import GeoMatchResult
from jansahayak.storage.base import compute_priority_score

_URGENCY_BASE_PRIORITY: dict[str, float] = {
    "P0": 10.0,
    "P1": 5.0,
    "P2": 2.0,
    "P3": 1.0,
}


def _vec_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"


class PostgresCaseRepository:
    """Production repository using PostGIS ST_DWithin and pgvector cosine similarity."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _connect(self) -> psycopg2.extensions.connection:
        return psycopg2.connect(self._dsn, cursor_factory=psycopg2.extras.RealDictCursor)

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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT p0_master_id, report_count, citizen_hashes
                FROM p0_incidents
                WHERE hazard_category = %s
                  AND created_at >= NOW() - (%s || ' hours')::interval
                  AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s)
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (hazard_category, window_hours, lon, lat, radius_m),
            )
            row = cur.fetchone()
            if row:
                hashes = list(row["citizen_hashes"] or [])
                if citizen_hash not in hashes:
                    hashes.append(citizen_hash)
                new_count = int(row["report_count"]) + 1
                cur.execute(
                    """
                    UPDATE p0_incidents
                    SET report_count = %s, citizen_hashes = %s::jsonb, updated_at = NOW()
                    WHERE p0_master_id = %s
                    """,
                    (new_count, json.dumps(hashes), row["p0_master_id"]),
                )
                return str(row["p0_master_id"]), True, new_count

            p0_id = f"P0-{uuid.uuid4().hex[:10].upper()}"
            cur.execute(
                """
                INSERT INTO p0_incidents (
                    p0_master_id, hazard_category, desk_queue, geom, lat, lon,
                    report_count, citizen_hashes
                ) VALUES (
                    %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s, %s,
                    1, %s::jsonb
                )
                """,
                (p0_id, hazard_category, desk_queue, lon, lat, lat, lon, json.dumps([citizen_hash])),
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
        vec_str = _vec_literal(embedding)

        with self._connect() as conn, conn.cursor() as cur:
            if has_gps:
                cur.execute(
                    """
                    SELECT case_id, status,
                           1 - (embedding <=> %s::vector) AS similarity,
                           ST_Distance(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography) AS distance_m
                    FROM master_cases
                    WHERE department = %s
                      AND service = %s
                      AND geom IS NOT NULL
                      AND COALESCE(closed_at, created_at) >= NOW() - (%s || ' days')::interval
                      AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, %s)
                    ORDER BY similarity DESC
                    LIMIT 10
                    """,
                    (vec_str, lon, lat, department, service, window_days, lon, lat, radius_m),
                )
            else:
                if not ward_or_gp:
                    return GeoMatchResult(match_status="NO_MATCH", used_gps=False)
                cur.execute(
                    """
                    SELECT case_id, status,
                           1 - (embedding <=> %s::vector) AS similarity,
                           NULL::double precision AS distance_m
                    FROM master_cases
                    WHERE department = %s
                      AND service = %s
                      AND LOWER(ward_or_gp) = LOWER(%s)
                      AND COALESCE(closed_at, created_at) >= NOW() - (%s || ' days')::interval
                    ORDER BY similarity DESC
                    LIMIT 10
                    """,
                    (vec_str, department, service, ward_or_gp, window_days),
                )
            rows = cur.fetchall()

        active_thresh = active_gps_threshold if has_gps else active_no_gps_threshold
        active_rows = [r for r in rows if r["status"] != "CLOSED"]
        closed_rows = [r for r in rows if r["status"] == "CLOSED"]

        if active_rows and float(active_rows[0]["similarity"]) >= active_thresh:
            top = active_rows[0]
            return GeoMatchResult(
                match_status="ACTIVE_MATCH",
                matched_case_id=str(top["case_id"]),
                similarity_score=round(float(top["similarity"]), 4),
                distance_m=round(float(top["distance_m"]), 2) if top["distance_m"] is not None else None,
                used_gps=has_gps,
                search_radius_m=radius_m if has_gps else None,
                matched_case_status=str(top["status"]),
            )

        if closed_rows and float(closed_rows[0]["similarity"]) >= closed_threshold:
            top = closed_rows[0]
            return GeoMatchResult(
                match_status="CLOSED_RECURRENCE",
                matched_case_id=str(top["case_id"]),
                similarity_score=round(float(top["similarity"]), 4),
                distance_m=round(float(top["distance_m"]), 2) if top["distance_m"] is not None else None,
                used_gps=has_gps,
                search_radius_m=radius_m if has_gps else None,
                matched_case_status=str(top["status"]),
            )

        top_sim = float(rows[0]["similarity"]) if rows else 0.0
        return GeoMatchResult(
            match_status="NO_MATCH",
            similarity_score=round(top_sim, 4),
            used_gps=has_gps,
            search_radius_m=radius_m if has_gps else None,
        )

    def _upsert_case_citizen(self, cur: Any, case_id: str, citizen_hash: str) -> bool:
        cur.execute(
            """
            INSERT INTO case_citizens (case_id, citizen_hash)
            VALUES (%s, %s)
            ON CONFLICT (case_id, citizen_hash)
            DO UPDATE SET last_reported_at = NOW(), report_count = case_citizens.report_count + 1
            RETURNING (xmax = 0) AS inserted
            """,
            (case_id, citizen_hash),
        )
        return bool(cur.fetchone()["inserted"])

    def fold_to_master_case(self, case_id: str, citizen_hash: str, alpha: float, cap: float) -> tuple[int, float]:
        with self._connect() as conn, conn.cursor() as cur:
            is_new = self._upsert_case_citizen(cur, case_id, citizen_hash)
            cur.execute("SELECT unique_reporter_count, base_priority FROM master_cases WHERE case_id = %s", (case_id,))
            row = cur.fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")
            unique_count = int(row["unique_reporter_count"]) + (1 if is_new else 0)
            new_prio = compute_priority_score(float(row["base_priority"]), unique_count, alpha=alpha, cap=cap)
            cur.execute(
                """
                UPDATE master_cases
                SET unique_reporter_count = %s, priority_score = %s, updated_at = NOW()
                WHERE case_id = %s
                """,
                (unique_count, new_prio, case_id),
            )
            return unique_count, new_prio

    def reopen_fake_closure(
        self,
        case_id: str,
        citizen_hash: str,
        reason: str,
        alpha: float,
        cap: float,
    ) -> tuple[int, float, int]:
        with self._connect() as conn, conn.cursor() as cur:
            is_new = self._upsert_case_citizen(cur, case_id, citizen_hash)
            cur.execute(
                "SELECT unique_reporter_count, base_priority, escalation_level, department, service FROM master_cases WHERE case_id = %s",
                (case_id,),
            )
            row = cur.fetchone()
            if not row:
                raise KeyError(f"Master case {case_id} not found")
            unique_count = int(row["unique_reporter_count"]) + (1 if is_new else 0)
            new_prio = compute_priority_score(float(row["base_priority"]), unique_count, alpha=alpha, cap=cap)
            new_esc = max(2, int(row["escalation_level"]))
            cur.execute(
                """
                UPDATE master_cases
                SET status = 'REOPENED_L2', escalation_level = %s, unique_reporter_count = %s,
                    priority_score = %s, closed_at = NULL, updated_at = NOW()
                WHERE case_id = %s
                """,
                (new_esc, unique_count, new_prio, case_id),
            )
            event_id = f"DMA-{uuid.uuid4().hex[:10].upper()}"
            cur.execute(
                """
                INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json)
                VALUES (%s, %s, 'FAKE_CLOSURE_RECURRENCE', 'HIGH', %s, %s::jsonb)
                """,
                (
                    event_id,
                    case_id,
                    f"Case {case_id} ({row['department']}/{row['service']}) recurred within 30d after closure; escalated to L2.",
                    json.dumps({"citizen_hash": citizen_hash, "reason": reason, "escalation_level": new_esc}),
                ),
            )
            return unique_count, new_prio, new_esc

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
        case_id = f"JS-{uuid.uuid4().hex[:10].upper()}"
        base_prio = _URGENCY_BASE_PRIORITY.get(urgency, 2.0)
        vec_str = _vec_literal(embedding)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO master_cases (
                    case_id, department, service, issue_summary, urgency, sla_hours,
                    ward_or_gp, geom, lat, lon, embedding, unique_reporter_count,
                    base_priority, priority_score, metadata_json
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s,
                    CASE WHEN %s IS NOT NULL AND %s IS NOT NULL
                         THEN ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
                         ELSE NULL END,
                    %s, %s, %s::vector, 1, %s, %s, %s::jsonb
                )
                """,
                (
                    case_id,
                    department,
                    service,
                    issue_summary,
                    urgency,
                    sla_hours,
                    ward_or_gp,
                    lon,
                    lat,
                    lon,
                    lat,
                    lat,
                    lon,
                    vec_str,
                    base_prio,
                    base_prio,
                    json.dumps(metadata or {}),
                ),
            )
            self._upsert_case_citizen(cur, case_id, citizen_hash)
        return case_id, 1, base_prio

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
    ) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                UPDATE master_cases
                SET status = %s,
                    closed_at = CASE WHEN %s = 'CLOSED' THEN NOW() ELSE NULL END,
                    updated_at = NOW()
                WHERE case_id = %s
                """,
                (status, status, case_id),
            )
            if cur.rowcount == 0:
                return None
        self.append_audit_ledger(
            thread_id=f"official-{operator_id}",
            case_id=case_id,
            node_name="OFFICIAL_PORTAL",
            action=f"STATUS_UPDATED_{status}",
            details={"operator_id": operator_id, "notes": notes},
        )
        return self.get_case(case_id)

    def assign_case_queue(self, case_id: str, queue_name: str, sla_hours: int, escalation_level: int) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                UPDATE master_cases
                SET assigned_queue = %s, sla_hours = %s, escalation_level = %s, updated_at = NOW()
                WHERE case_id = %s
                """,
                (queue_name, sla_hours, escalation_level, case_id),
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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO triage_corrections (correction_id, thread_id, stage, original_json, corrected_json, notes)
                VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, %s)
                """,
                (
                    corr_id,
                    thread_id,
                    stage,
                    json.dumps(original_json) if original_json is not None else None,
                    json.dumps(corrected_json),
                    notes,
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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO audit_ledger (entry_id, thread_id, case_id, node_name, action, details_json)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                """,
                (entry_id, thread_id, case_id, node_name, action, json.dumps(details or {})),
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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO dispatch_events (dispatch_id, thread_id, case_id, queue_name, is_p0, receipt_json)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                """,
                (dispatch_id, thread_id, case_id, queue_name, is_p0, json.dumps(receipt)),
            )

    def upsert_thread(
        self,
        thread_id: str,
        status: str,
        interrupt_type: str | None = None,
        master_case_id: str | None = None,
    ) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO agent_threads (thread_id, status, interrupt_type, master_case_id)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (thread_id) DO UPDATE SET
                    status = EXCLUDED.status,
                    interrupt_type = EXCLUDED.interrupt_type,
                    master_case_id = COALESCE(EXCLUDED.master_case_id, agent_threads.master_case_id),
                    updated_at = NOW()
                """,
                (thread_id, status, interrupt_type, master_case_id),
            )

    def list_threads(
        self,
        interrupt_types: tuple[str, ...] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            if interrupt_types:
                cur.execute(
                    "SELECT * FROM agent_threads WHERE interrupt_type = ANY(%s) ORDER BY updated_at DESC LIMIT %s",
                    (list(interrupt_types), limit),
                )
            else:
                cur.execute(
                    "SELECT * FROM agent_threads ORDER BY updated_at DESC LIMIT %s",
                    (limit,),
                )
            return [dict(r) for r in cur.fetchall()]

    def get_case(self, case_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s", (case_id,))
            row = cur.fetchone()
            return dict(row) if row else None

    def list_cases(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases ORDER BY priority_score DESC, updated_at DESC LIMIT %s", (limit,))
            return [dict(r) for r in cur.fetchall()]

    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM p0_incidents ORDER BY updated_at DESC LIMIT %s", (limit,))
            return [dict(r) for r in cur.fetchall()]

    def list_dm_audit_feed(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM dm_audit_feed ORDER BY created_at DESC LIMIT %s", (limit,))
            return [dict(r) for r in cur.fetchall()]

    def list_audit_ledger(self, thread_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            if thread_id:
                cur.execute("SELECT * FROM audit_ledger WHERE thread_id = %s ORDER BY created_at ASC LIMIT %s", (thread_id, limit))
            else:
                cur.execute("SELECT * FROM audit_ledger ORDER BY created_at DESC LIMIT %s", (limit,))
            return [dict(r) for r in cur.fetchall()]

    def list_triage_corrections(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM triage_corrections ORDER BY created_at DESC LIMIT %s", (limit,))
            return [dict(r) for r in cur.fetchall()]

    def get_dashboard_stats(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) AS cnt FROM master_cases")
            total = cur.fetchone()["cnt"]
            cur.execute("SELECT COUNT(*) AS cnt FROM master_cases WHERE status != 'CLOSED'")
            active = cur.fetchone()["cnt"]
            cur.execute("SELECT COUNT(*) AS cnt FROM master_cases WHERE status = 'REOPENED_L2'")
            reopened = cur.fetchone()["cnt"]
            cur.execute("SELECT COUNT(*) AS cnt FROM p0_incidents")
            p0s = cur.fetchone()["cnt"]
            cur.execute("SELECT COUNT(*) AS cnt FROM dispatch_events")
            dispatches = cur.fetchone()["cnt"]
            cur.execute("SELECT department, COUNT(*) AS cnt FROM master_cases GROUP BY department")
            depts = {r["department"]: r["cnt"] for r in cur.fetchall()}
            cur.execute("SELECT urgency, COUNT(*) AS cnt FROM master_cases GROUP BY urgency")
            urgencies = {r["urgency"]: r["cnt"] for r in cur.fetchall()}
        return {
            "total_master_cases": total,
            "active_master_cases": active,
            "reopened_l2_cases": reopened,
            "p0_incidents": p0s,
            "total_dispatches": dispatches,
            "by_department": depts,
            "by_urgency": urgencies,
        }
