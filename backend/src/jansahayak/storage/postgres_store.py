"""PostgreSQL + pgvector + PostGIS repository implementation for production."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

import psycopg2
import psycopg2.extras

from jansahayak.schemas.triage import GeoMatchResult
from jansahayak.privacy import mask_pii
from jansahayak.reports import LEGACY_DISPATCHES_SQL, historical_dispatch_report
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
    max_urgency,
    prepare_case_status_update,
    resolve_daily_increment,
    score_to_urgency_tier,
)


def _vec_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"


class PostgresCaseRepository:
    """Production repository using PostGIS ST_DWithin and pgvector cosine similarity."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn
        # Existing databases do not rerun docker-entrypoint init.sql.
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS case_reports (
                    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
                    report_id TEXT NOT NULL, summary TEXT NOT NULL, kind TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (case_id, report_id)
                )
            """)
            cur.execute("""
                SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                  AND table_name = 'case_reports' AND column_name = 'details'
            """)
            migrate_reports = not cur.fetchone()
            cur.execute("""
                ALTER TABLE case_reports ADD COLUMN IF NOT EXISTS details JSONB,
                    ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
                    ADD COLUMN IF NOT EXISTS closed_by TEXT
            """)
            if migrate_reports:
                cur.execute(LEGACY_DISPATCHES_SQL)
                for row in cur.fetchall():
                    report = historical_dispatch_report(row)
                    if report:
                        cur.execute("""
                            INSERT INTO case_reports (case_id, report_id, summary, kind, created_at, details)
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb) ON CONFLICT DO NOTHING
                        """, report)
                # Preserve pre-migration closures without attributing them to a reviewing officer.
                cur.execute("""
                    UPDATE case_reports r SET closed_at = COALESCE(m.closed_at, m.updated_at)
                    FROM master_cases m WHERE m.case_id = r.case_id AND m.status = 'CLOSED'
                      AND r.kind <> 'original' AND r.closed_at IS NULL
                """)
            cur.execute("CREATE INDEX IF NOT EXISTS idx_case_reports_case ON case_reports(case_id, created_at)")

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
                    new_count = len(hashes)
                    cur.execute(
                        """
                        UPDATE p0_incidents
                        SET report_count = %s, citizen_hashes = %s::jsonb, updated_at = NOW()
                        WHERE p0_master_id = %s
                        """,
                        (new_count, json.dumps(hashes), row["p0_master_id"]),
                    )
                else:
                    new_count = int(row["report_count"])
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

    def _record_case_report(self, cur: Any, case_id: str, report_id: str | None, summary: str | None, kind: str, details: dict[str, Any] | None) -> None:
        masked, _ = mask_pii((summary or "").strip())
        cur.execute(
            "INSERT INTO case_reports (case_id, report_id, summary, kind, details) VALUES (%s, %s, %s, %s, %s::jsonb) ON CONFLICT (case_id, report_id) DO NOTHING",
            (case_id, report_id or uuid.uuid4().hex, masked, kind, json.dumps(details) if details else None),
        )

    def _require_reports_closed(self, cur: Any, case_id: str) -> None:
        cur.execute(f"SELECT 1 FROM case_reports WHERE case_id = %s AND {OPEN_REPORT_FILTER} LIMIT 1", (case_id,))
        if cur.fetchone():
            raise PendingCaseReportsError(case_id)

    def close_case_report(self, case_id: str, report_id: str, operator_id: str, actor_role: str) -> bool:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT status, metadata_json FROM master_cases WHERE case_id = %s FOR UPDATE", (case_id,))
            master = cur.fetchone()
            if not master:
                return False
            require_case_officer(master["status"], master["metadata_json"] or {}, actor_role)
            cur.execute("""
                UPDATE case_reports SET closed_by = CASE WHEN closed_at IS NULL THEN %s ELSE closed_by END,
                    closed_at = COALESCE(closed_at, NOW())
                WHERE case_id = %s AND report_id = %s AND kind <> 'original'
            """, (operator_id, case_id, report_id))
            return cur.rowcount == 1

    def case_dispatch_threads(self, case_id: str) -> list[str]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT DISTINCT thread_id FROM dispatch_events WHERE case_id = %s", (case_id,))
            return [r["thread_id"] for r in cur.fetchall()]

    def list_case_reports(self, case_id: str) -> list[dict[str, Any]] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT issue_summary, created_at FROM master_cases WHERE case_id = %s", (case_id,))
            case = cur.fetchone()
            if not case:
                return None
            cur.execute("SELECT report_id, summary, kind, created_at, details, closed_at, closed_by FROM case_reports WHERE case_id = %s ORDER BY CASE WHEN kind = 'original' THEN 0 ELSE 1 END, created_at, report_id", (case_id,))
            reports = [dict(row) for row in cur.fetchall()]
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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT status FROM master_cases WHERE case_id = %s FOR UPDATE", (case_id,))
            master = cur.fetchone()
            if not master:
                raise KeyError(case_id)
            if master["status"] == "CLOSED":
                raise MasterAlreadyClosedError(case_id)
            is_new = self._upsert_case_citizen(cur, case_id, citizen_hash)
            self._record_case_report(cur, case_id, report_id, report_summary, "merged", report_details)
            cur.execute(
                """
                SELECT unique_reporter_count, base_priority, priority_score, urgency, urgency_score,
                       daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                       sla_hours, escalation_level
                FROM master_cases WHERE case_id = %s
                """,
                (case_id,),
            )
            row = cur.fetchone()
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

            if not is_new:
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
            candidate_score = max(old_score + 5.0, float(incoming_urgency_score or 0.0), URGENCY_MIN_SCORE.get(corroborated_urgency, 1.0))
            new_score = min(100.0, round(candidate_score, 2))
            new_urgency = max_urgency(corroborated_urgency, score_to_urgency_tier(new_score))
            urgency_escalated = (
                URGENCY_RANK.get(new_urgency, 0) > URGENCY_RANK.get(old_urgency, 0)
                or new_score > old_score
            )
            base_prio = max(float(row["base_priority"]), URGENCY_BASE_PRIORITY.get(new_urgency, 2.0))
            new_prio = compute_priority_score(base_prio, unique_count, alpha=alpha, cap=cap)
            new_sla = min(old_sla, URGENCY_SLA_CAP.get(new_urgency, old_sla))

            cur.execute(
                """
                UPDATE master_cases
                SET unique_reporter_count = %s, base_priority = %s, priority_score = %s,
                    urgency = %s, urgency_score = %s, sla_hours = %s, updated_at = NOW()
                WHERE case_id = %s
                """,
                (unique_count, base_prio, new_prio, new_urgency, new_score, new_sla, case_id),
            )
            return FoldResult(
                unique_reporter_count=unique_count,
                priority_score=new_prio,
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
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT status FROM master_cases WHERE case_id = %s FOR UPDATE", (case_id,))
            master = cur.fetchone()
            if not master:
                raise KeyError(case_id)
            is_new = self._upsert_case_citizen(cur, case_id, citizen_hash)
            self._record_case_report(cur, case_id, report_id, report_summary, "recurrence", report_details)
            cur.execute(
                """
                SELECT unique_reporter_count, base_priority, priority_score, urgency, urgency_score,
                       daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                       sla_hours, escalation_level, department, service
                FROM master_cases WHERE case_id = %s
                """,
                (case_id,),
            )
            row = cur.fetchone()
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

            if is_new:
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
                new_prio = compute_priority_score(base_prio, unique_count, alpha=alpha, cap=cap)
                new_sla = min(old_sla, URGENCY_SLA_CAP.get(new_urgency, old_sla), 12)
            else:
                unique_count = old_count
                new_urgency = old_urgency
                new_score = round(min(100.0, old_score), 2)
                urgency_escalated = False
                base_prio = float(row["base_priority"])
                new_prio = float(row["priority_score"])
                new_sla = min(old_sla, 12)

            cur.execute(
                """
                UPDATE master_cases
                SET status = 'REOPENED_L2', escalation_level = %s, unique_reporter_count = %s,
                    base_priority = %s, priority_score = %s, urgency = %s, urgency_score = %s, sla_hours = %s,
                    aging_anchor_at = NOW(), work_started_at = NULL, closed_at = NULL, updated_at = NOW()
                WHERE case_id = %s
                """,
                (new_esc, unique_count, base_prio, new_prio, new_urgency, new_score, new_sla, case_id),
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
            return FoldResult(
                unique_reporter_count=unique_count,
                priority_score=new_prio,
                urgency=new_urgency,
                urgency_score=new_score,
                sla_hours=new_sla,
                is_new_citizen=is_new,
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
        vec_str = _vec_literal(embedding)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO master_cases (
                    case_id, department, service, issue_summary, urgency, urgency_score,
                    daily_urgency_escalation, daily_urgency_increment, escalation_reason,
                    sla_hours, ward_or_gp, geom, lat, lon, embedding, unique_reporter_count,
                    base_priority, priority_score, metadata_json
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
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
                    eff_urgency,
                    score,
                    daily_urgency_escalation,
                    inc,
                    effective_reason,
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
            self._record_case_report(cur, case_id, report_id, issue_summary, "original", report_details)
        return case_id, 1, base_prio, score

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
        actor_role: str = "DEPARTMENT_OFFICER",
    ) -> dict[str, Any] | None:
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s FOR UPDATE", (case_id,))
            row = cur.fetchone()
            if not row:
                return None

            stored_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(str(row["urgency"]), 45.0))
            eff_score, eff_urgency, _, _ = compute_effective_aging(
                stored_score=stored_score,
                stored_urgency=str(row["urgency"]),
                status=str(row["status"]),
                daily_escalation=bool(row["daily_urgency_escalation"]),
                daily_increment=float(row["daily_urgency_increment"] or 0.0),
                aging_anchor_at=row.get("aging_anchor_at") or row.get("created_at"),
                now=now,
            )

            meta = dict(row.get("metadata_json") or {})
            effective_status, next_esc, next_queue, meta, dm_event = prepare_case_status_update(
                case_id=case_id,
                department=str(row["department"]),
                old_status=str(row["status"]),
                requested_status=status,
                current_escalation=int(row["escalation_level"] or 0),
                current_queue=row.get("assigned_queue"),
                meta=meta,
                operator_id=operator_id,
                actor_role=actor_role,
                notes=notes,
                now_iso=now_iso,
            )

            if effective_status == "CLOSED":
                self._require_reports_closed(cur, case_id)

            if effective_status in ("IN_PROGRESS", "CLOSED"):
                cur.execute(
                    """
                    UPDATE master_cases
                    SET status = %s, escalation_level = %s, assigned_queue = %s,
                        urgency = %s, urgency_score = %s,
                        work_started_at = COALESCE(work_started_at, NOW()),
                        closed_at = CASE WHEN %s = 'CLOSED' THEN NOW() ELSE NULL END,
                        metadata_json = %s::jsonb,
                        updated_at = NOW()
                    WHERE case_id = %s
                    """,
                    (effective_status, next_esc, next_queue, eff_urgency, eff_score, effective_status, json.dumps(meta), case_id),
                )
            elif effective_status == "ESCALATED_DM":
                cur.execute(
                    """
                    UPDATE master_cases
                    SET status = %s, escalation_level = %s, assigned_queue = %s,
                        urgency = %s, urgency_score = %s,
                        work_started_at = CASE WHEN %s = 'UNDER_REVIEW' THEN COALESCE(work_started_at, NOW()) ELSE NULL END,
                        aging_anchor_at = NOW(), closed_at = NULL,
                        metadata_json = %s::jsonb, updated_at = NOW()
                    WHERE case_id = %s
                    """,
                    (effective_status, next_esc, next_queue, eff_urgency, eff_score, str(meta.get("dm_review_status") or ""), json.dumps(meta), case_id),
                )
            else:
                cur.execute(
                    """
                    UPDATE master_cases
                    SET status = %s, escalation_level = %s, assigned_queue = %s,
                        urgency = %s, urgency_score = %s,
                        work_started_at = NULL, aging_anchor_at = NOW(),
                        closed_at = NULL, metadata_json = %s::jsonb, updated_at = NOW()
                    WHERE case_id = %s
                    """,
                    (effective_status, next_esc, next_queue, eff_urgency, eff_score, json.dumps(meta), case_id),
                )
            if dm_event:
                ev_type, ev_sev, ev_sum, ev_pay = dm_event
                cur.execute(
                    """
                    INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json)
                    VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                    """,
                    (f"DMA-{uuid.uuid4().hex[:10].upper()}", case_id, ev_type, ev_sev, ev_sum, json.dumps(ev_pay)),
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
        now_iso = datetime.now(timezone.utc).isoformat()
        cleaned = note.strip()
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s", (case_id,))
            row = cur.fetchone()
            if not row:
                return None
            meta = dict(row.get("metadata_json") or {})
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
            officer_notes.append(
                {
                    "note_id": f"NOTE-{uuid.uuid4().hex[:8].upper()}",
                    "operator_id": operator_id,
                    "role": "DM" if actor_role.upper() == "DM" else "DEPARTMENT_OFFICER",
                    "note": cleaned,
                    "status": str(row["status"]),
                    "created_at": now_iso,
                }
            )
            meta["officer_notes"] = officer_notes
            cur.execute(
                "UPDATE master_cases SET metadata_json = %s::jsonb, updated_at = NOW() WHERE case_id = %s",
                (json.dumps(meta), case_id),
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
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s", (case_id,))
            row = cur.fetchone()
            if not row:
                return None
            meta = dict(row.get("metadata_json") or {})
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
            cur.execute(
                "UPDATE master_cases SET metadata_json = %s::jsonb, updated_at = NOW() WHERE case_id = %s",
                (json.dumps(meta), case_id),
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
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s FOR UPDATE", (case_id,))
            row = cur.fetchone()
            if not row:
                return None

            stored_score = float(row["urgency_score"] or URGENCY_DEFAULT_SCORE.get(str(row["urgency"]), 45.0))
            eff_score, eff_urgency, _, _ = compute_effective_aging(
                stored_score=stored_score,
                stored_urgency=str(row["urgency"]),
                status=str(row["status"]),
                daily_escalation=bool(row["daily_urgency_escalation"]),
                daily_increment=float(row["daily_urgency_increment"] or 0.0),
                aging_anchor_at=row.get("aging_anchor_at") or row.get("created_at"),
                now=now,
            )
            meta = dict(row.get("metadata_json") or {})
            meta, next_status, next_esc, v_status, audit_action, escalated_to_dm = apply_resolution_feedback(
                meta=meta,
                current_escalation=int(row["escalation_level"] or 0),
                current_queue=row.get("assigned_queue"),
                decision=decision,
                comment=comment,
                citizen_id=citizen_id,
                now_iso=now_iso,
            )
            if next_status == "CLOSED":
                self._require_reports_closed(cur, case_id)

            next_queue = row.get("assigned_queue")
            next_sla = int(row.get("sla_hours") or 48)
            if decision == "REOPEN":
                if escalated_to_dm:
                    eff_score, eff_urgency = bump_urgency_tier_and_score(
                        eff_score,
                        eff_urgency,
                        min_tier="P0",
                        min_boost=15.0,
                    )
                    next_sla = min(next_sla, 6)
                    next_queue = "DM_ESCALATION_DESK"
                    cur.execute(
                        """
                        INSERT INTO dm_audit_feed (event_id, case_id, event_type, severity, summary, payload_json)
                        VALUES (%s, %s, 'REPEAT_NEGATIVE_FEEDBACK_DM_ESCALATION', 'CRITICAL', %s, %s::jsonb)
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
                cur.execute(
                    """
                    UPDATE master_cases
                    SET status = %s, escalation_level = %s, assigned_queue = %s, sla_hours = %s,
                        urgency = %s, urgency_score = %s,
                        work_started_at = NULL, aging_anchor_at = NOW(),
                        closed_at = NULL, metadata_json = %s::jsonb, updated_at = NOW()
                    WHERE case_id = %s
                    """,
                    (next_status, next_esc, next_queue, next_sla, eff_urgency, eff_score, json.dumps(meta), case_id),
                )
            else:
                cur.execute(
                    """
                    UPDATE master_cases
                    SET status = %s, escalation_level = %s, urgency = %s, urgency_score = %s,
                        work_started_at = COALESCE(work_started_at, NOW()),
                        closed_at = COALESCE(closed_at, NOW()),
                        metadata_json = %s::jsonb, updated_at = NOW()
                    WHERE case_id = %s
                    """,
                    (next_status, next_esc, eff_urgency, eff_score, json.dumps(meta), case_id),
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
        report_id: str | None = None,
    ) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO dispatch_events (dispatch_id, thread_id, case_id, queue_name, is_p0, receipt_json)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                """,
                (dispatch_id, thread_id, case_id, queue_name, is_p0, json.dumps(receipt)),
            )
            if report_id:
                cur.execute("""
                    UPDATE case_reports SET details = COALESCE(details, '{}'::jsonb) || %s::jsonb
                    WHERE case_id = %s AND report_id = %s AND NOT (COALESCE(details, '{}'::jsonb) ? 'ticket_id')
                """, (json.dumps({"ticket_id": receipt["ticket_id"], "queue": queue_name}), case_id, report_id))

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

    def _row_to_case(self, row: dict[str, Any], as_of: datetime | None = None) -> dict[str, Any]:
        item = dict(row)
        item["metadata"] = item.get("metadata_json") or {}
        stored_urgency = str(item.get("urgency") or "P2")
        stored_score = float(item.get("urgency_score") if item.get("urgency_score") is not None else URGENCY_DEFAULT_SCORE.get(stored_urgency, 45.0))
        daily_esc = bool(item.get("daily_urgency_escalation"))
        daily_inc = resolve_daily_increment(daily_esc, float(item.get("daily_urgency_increment") or 0.0))
        anchor = item.get("aging_anchor_at") or item.get("created_at")
        eff_score, eff_urgency, days_unseen, daily_added = compute_effective_aging(
            stored_score=stored_score,
            stored_urgency=stored_urgency,
            status=str(item.get("status") or "OPEN"),
            daily_escalation=daily_esc,
            daily_increment=daily_inc,
            aging_anchor_at=anchor,
            now=as_of,
        )
        item["urgency"] = eff_urgency
        item["urgency_rank"] = URGENCY_RANK.get(eff_urgency, 0)
        item["urgency_score"] = eff_score
        item["base_urgency_score"] = round(stored_score, 2)
        item["daily_urgency_escalation"] = daily_esc
        item["daily_urgency_increment"] = daily_inc
        item["anti_starvation_default"] = not daily_esc
        item["days_unseen"] = days_unseen
        item["daily_urgency_added"] = daily_added
        return item

    def get_case(self, case_id: str, as_of: datetime | None = None) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(CASE_WITH_OPEN_REPORTS + " WHERE case_id = %s", (case_id,))
            row = cur.fetchone()
            return self._row_to_case(row, as_of=as_of) if row else None

    def list_case_page(
        self, *, page: int = 1, limit: int = 20, department: str | None = None,
        status: str | None = None, search: str | None = None, as_of: datetime | None = None,
        summary_only: bool = False,
    ) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            conn.set_session(isolation_level="REPEATABLE READ", readonly=True)
            return read_case_page(
                cur, postgres=True, hydrate=self._row_to_case, page=page, limit=limit,
                department=department, status=status, search=search, as_of=as_of, summary_only=summary_only,
            )

    def list_cases(self, limit: int = 100, as_of: datetime | None = None) -> list[dict[str, Any]]:
        return self.list_case_page(limit=limit, as_of=as_of)["cases"] if limit > 0 else []

    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM p0_incidents ORDER BY report_count DESC, updated_at DESC LIMIT %s", (limit,))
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
            cur.execute("SELECT COUNT(*) AS cnt FROM master_cases WHERE status = 'ESCALATED_DM'")
            dm_escalated = cur.fetchone()["cnt"]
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
            "reopened_l2_cases": reopened + dm_escalated,
            "dm_escalated_cases": dm_escalated,
            "p0_incidents": p0s,
            "total_dispatches": dispatches,
            "by_department": depts,
            "by_urgency": urgencies,
        }

    def _ensure_followup_table(self, cur: Any) -> None:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS citizen_followups (
                request_id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL,
                requested_by TEXT NOT NULL,
                operator_id TEXT NOT NULL,
                prompt TEXT NOT NULL,
                prompt_hi TEXT NOT NULL DEFAULT '',
                requested_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                status TEXT NOT NULL DEFAULT 'PENDING',
                citizen_reply_text TEXT,
                citizen_attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                fulfilled_at TIMESTAMPTZ
            )
            """
        )

    def list_case_followups(self, case_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn, conn.cursor() as cur:
            self._ensure_followup_table(cur)
            cur.execute(
                "SELECT * FROM citizen_followups WHERE case_id = %s ORDER BY created_at ASC",
                (case_id,),
            )
            rows = []
            for r in cur.fetchall():
                rows.append(
                    {
                        "request_id": r["request_id"],
                        "case_id": r["case_id"],
                        "requested_by": r["requested_by"],
                        "operator_id": r["operator_id"],
                        "prompt": r["prompt"],
                        "prompt_hi": r["prompt_hi"] or r["prompt"],
                        "requested_items": list(r.get("requested_items_json") or []),
                        "status": r["status"],
                        "citizen_reply_text": r["citizen_reply_text"],
                        "citizen_attachments": list(r.get("citizen_attachments_json") or []),
                        "created_at": str(r["created_at"]),
                        "fulfilled_at": str(r["fulfilled_at"]) if r.get("fulfilled_at") else None,
                    }
                )
            return rows

    def create_followup_request(
        self,
        case_id: str,
        requested_by: str,
        operator_id: str,
        prompt: str,
        prompt_hi: str = "",
        requested_items: list[str] | None = None,
    ) -> dict[str, Any] | None:
        req_id = f"REQ-{uuid.uuid4().hex[:10].upper()}"
        with self._connect() as conn, conn.cursor() as cur:
            self._ensure_followup_table(cur)
            cur.execute("SELECT case_id FROM master_cases WHERE case_id = %s", (case_id,))
            if not cur.fetchone():
                return None
            cur.execute(
                """
                INSERT INTO citizen_followups (
                    request_id, case_id, requested_by, operator_id,
                    prompt, prompt_hi, requested_items_json, status
                ) VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, 'PENDING')
                RETURNING *
                """,
                (req_id, case_id, requested_by, operator_id, prompt, prompt_hi or prompt, json.dumps(requested_items or [])),
            )
            r = cur.fetchone()
            return {
                "request_id": r["request_id"],
                "case_id": r["case_id"],
                "requested_by": r["requested_by"],
                "operator_id": r["operator_id"],
                "prompt": r["prompt"],
                "prompt_hi": r["prompt_hi"] or r["prompt"],
                "requested_items": list(r.get("requested_items_json") or []),
                "status": r["status"],
                "citizen_reply_text": r["citizen_reply_text"],
                "citizen_attachments": list(r.get("citizen_attachments_json") or []),
                "created_at": str(r["created_at"]),
                "fulfilled_at": None,
            }

    def fulfill_followup_request(
        self,
        case_id: str,
        citizen_text: str | None,
        attachments: list[dict[str, Any]] | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any] | None:
        att_list = list(attachments or [])
        with self._connect() as conn, conn.cursor() as cur:
            self._ensure_followup_table(cur)
            cur.execute("SELECT * FROM master_cases WHERE case_id = %s", (case_id,))
            case_row = cur.fetchone()
            if not case_row:
                return None
            cur.execute(
                "SELECT * FROM citizen_followups WHERE case_id = %s AND status = 'PENDING' ORDER BY created_at DESC LIMIT 1",
                (case_id,),
            )
            target = cur.fetchone()
            req_id = str(target["request_id"]) if target else f"REQ-{uuid.uuid4().hex[:10].upper()}"
            if target:
                cur.execute(
                    """
                    UPDATE citizen_followups
                    SET status = 'FULFILLED', citizen_reply_text = %s, citizen_attachments_json = %s::jsonb, fulfilled_at = NOW()
                    WHERE request_id = %s RETURNING *
                    """,
                    (citizen_text or "", json.dumps(att_list), req_id),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO citizen_followups (
                        request_id, case_id, requested_by, operator_id,
                        prompt, prompt_hi, status, citizen_reply_text, citizen_attachments_json, fulfilled_at
                    ) VALUES (%s, %s, 'citizen', 'citizen', 'Additional details submitted', 'अतिरिक्त जानकारी प्रदान की गई', 'FULFILLED', %s, %s::jsonb, NOW())
                    RETURNING *
                    """,
                    (req_id, case_id, citizen_text or "", json.dumps(att_list)),
                )
            r = cur.fetchone()
            return {
                "request_id": r["request_id"],
                "case_id": r["case_id"],
                "requested_by": r["requested_by"],
                "operator_id": r["operator_id"],
                "prompt": r["prompt"],
                "prompt_hi": r["prompt_hi"] or r["prompt"],
                "requested_items": list(r.get("requested_items_json") or []),
                "status": r["status"],
                "citizen_reply_text": r["citizen_reply_text"],
                "citizen_attachments": list(r.get("citizen_attachments_json") or []),
                "created_at": str(r["created_at"]),
                "fulfilled_at": str(r["fulfilled_at"]) if r.get("fulfilled_at") else None,
            }
