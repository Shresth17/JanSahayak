"""Transactional safeguards shared by SQLite and PostgreSQL repositories."""
import json
import time
from datetime import datetime, timezone

from jansahayak.guardrails import clean_input
from jansahayak.rules.ontology import HAZARD_TO_DESK_MAP
from jansahayak.rules.severity import assess, decision_evidence

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS case_risk (case_id TEXT PRIMARY KEY REFERENCES master_cases(case_id) ON DELETE CASCADE,
        intrinsic INTEGER NOT NULL, vulnerability INTEGER NOT NULL)""",
    "CREATE TABLE IF NOT EXISTS intake_limits (identity_key TEXT PRIMARY KEY, hour_bucket BIGINT NOT NULL, used INTEGER NOT NULL)",
    """CREATE TABLE IF NOT EXISTS intake_metrics (thread_id TEXT PRIMARY KEY, department TEXT, language TEXT,
        voice INTEGER, gps INTEGER, reviewed INTEGER, merged INTEGER, flagged INTEGER, masked INTEGER, disposition TEXT)""",
    "CREATE TABLE IF NOT EXISTS p0_evidence (incident TEXT PRIMARY KEY, caption TEXT, field_report TEXT)",
    "CREATE TABLE IF NOT EXISTS p0_reviews (incident TEXT PRIMARY KEY, disposition TEXT NOT NULL)",
)


class SafeguardRepository:
    def save_risk(self, cur, case_id, factors):
        intrinsic = sum(factors[k]["points"] for k in ("domain","scope","deterioration"))
        vulnerability = factors["vulnerability"]["points"]
        cur.execute(self.sql("""INSERT INTO case_risk VALUES (?,?,?) ON CONFLICT(case_id) DO UPDATE SET
            intrinsic=excluded.intrinsic, vulnerability=excluded.vulnerability
            WHERE excluded.intrinsic + excluded.vulnerability > case_risk.intrinsic + case_risk.vulnerability"""),
            (case_id, intrinsic, vulnerability))

    def load_legacy_risk(self, cur):
        cur.execute("""SELECT m.case_id, m.issue_summary FROM master_cases m
            LEFT JOIN case_risk r ON r.case_id=m.case_id WHERE r.case_id IS NULL""")
        for row in cur.fetchall():
            self.save_risk(cur, row["case_id"], assess(row["issue_summary"] or ""))

    def case_has_citizen(self, case_id, citizen_hash):
        with self.safety_cursor() as cur:
            cur.execute(self.sql("SELECT 1 FROM case_citizens WHERE case_id=? AND citizen_hash=?"), (case_id, citizen_hash))
            return bool(cur.fetchone())

    def reserve_intake(self, key, limit):
        hour = int(time.time() // 3600)
        with self.safety_cursor() as cur:
            cur.execute(self.sql("DELETE FROM intake_limits WHERE hour_bucket < ?"), (hour,))
            cur.execute(self.sql("""INSERT INTO intake_limits VALUES (?, ?, 1)
                ON CONFLICT(identity_key) DO UPDATE SET used=intake_limits.used+1 WHERE intake_limits.used < ?"""),
                        (key, hour, limit))
            return cur.rowcount == 1

    def record_intake_metrics(self, state, pending):
        decision = decision_evidence(state)
        department = (state.get("triage_output") or {}).get("department") or (state.get("routing_decision") or {}).get("department")
        category = (state.get("redirect_card") or {}).get("category") or state.get("status", "")
        with self.safety_cursor() as cur:
            cur.execute(self.sql("""INSERT INTO intake_metrics VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(thread_id) DO UPDATE SET department=excluded.department, language=excluded.language,
                voice=excluded.voice, gps=excluded.gps, reviewed=CASE WHEN intake_metrics.reviewed=1 THEN 1 ELSE excluded.reviewed END,
                merged=excluded.merged, flagged=excluded.flagged, masked=excluded.masked, disposition=excluded.disposition"""),
                (state["thread_id"], department, decision["language"], int("audio" in decision["modalities"]), int(decision["gps"]),
                 int(pending in ("HITL_TRIAGE","HITL_OPERATOR") or decision["human_verified"]), int(state.get("case_action")=="FOLD"),
                 int("instruction_filtered" in decision["flags"]), decision["pii_masked"], category))

            audit_events = list(decision["flags"])
            if state.get("redirect_card"):
                audit_events.append("redirect_" + category)
            if decision["pii_masked"]:
                audit_events.append("pii_masked")
            for event in audit_events:
                cur.execute(self.sql("""INSERT INTO audit_ledger (entry_id,thread_id,case_id,node_name,action,details_json,created_at)
                    VALUES (?,?,?,'intake_guardrail',?,?,?) ON CONFLICT(entry_id) DO NOTHING"""),
                    ("guard-"+state["thread_id"]+"-"+event, state["thread_id"], state.get("master_case_id"), event,
                     json.dumps({"language":decision["language"]}), datetime.now(timezone.utc).isoformat()))

    def safeguard_stats(self, department=None):
        where = " WHERE department=?" if department else ""
        with self.safety_cursor() as cur:
            args = (department,) if department else ()
            cur.execute(self.sql("""SELECT department, language, voice, gps, COUNT(*) AS reports, SUM(reviewed) AS reviews,
                SUM(merged) AS merges FROM intake_metrics""" + where + " GROUP BY department, language, voice, gps"), args)
            groups = [dict(row) for row in cur.fetchall()]
            cur.execute(self.sql("SELECT disposition,COUNT(*) AS total,SUM(flagged) AS flags,SUM(masked) AS masked FROM intake_metrics" + where + " GROUP BY disposition"), args)
            events = [dict(row) for row in cur.fetchall()]
            action = "corrected_json->>'action'" if self.postgres else "json_extract(corrected_json,'$.action')"
            cur.execute(self.sql(f"""SELECT department,language,COUNT(*) AS decisions,
                SUM(CASE WHEN {action}='override' OR stage='HITL_TRIAGE' THEN 1 ELSE 0 END) AS overrides
                FROM triage_corrections JOIN intake_metrics USING(thread_id)""" + where + " GROUP BY department,language"), args)
            overrides = [dict(row) for row in cur.fetchall()]
            cur.execute("SELECT disposition,COUNT(*) AS total FROM p0_reviews GROUP BY disposition")
            visual = {r["disposition"]:r["total"] for r in cur.fetchall()} if not department else {}
        return {"cohorts": groups, "events": events, "overrides": overrides, "visual_reviews": visual}

    def sweep_slas(self, department=None):
        now = datetime.now(timezone.utc)
        with self.safety_cursor() as cur:
            age = "EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP-created_at))/3600" if self.postgres else "(julianday('now')-julianday(created_at))*24"
            cur.execute(self.sql(f"""SELECT case_id, escalation_level, CASE WHEN {age} >= 2*sla_hours THEN 2 ELSE 1 END AS target
                FROM master_cases WHERE status='OPEN' AND sla_hours > 0 AND {age} >= sla_hours AND escalation_level<2""" +
                (" AND department=?" if department else "")), (department,) if department else ())
            for row in cur.fetchall():
                level = row["target"]
                cur.execute(self.sql("UPDATE master_cases SET escalation_level=? WHERE case_id=? AND status='OPEN' AND escalation_level<?"),
                            (level,row["case_id"],level))
                if cur.rowcount:
                    cur.execute(self.sql("""INSERT INTO dm_audit_feed (event_id,case_id,event_type,severity,summary,payload_json,created_at)
                        VALUES (?,?,'SLA_BREACH','HIGH',?,'{}',?) ON CONFLICT(event_id) DO NOTHING"""),
                        (f"SLA-{row['case_id']}-{level}",row["case_id"],f"Unseen complaint exceeded its service window. Escalated to L{level}.",now.isoformat()))

    def get_dashboard_stats(self, department=None):
        where = " WHERE department=?" if department else ""
        args = (department,) if department else ()
        with self.safety_cursor() as cur:
            cur.execute(self.sql("SELECT status, department, urgency, COUNT(*) AS total FROM master_cases"
                                 + where + " GROUP BY status, department, urgency"), args)
            rows = cur.fetchall()
            by_department, by_urgency = {}, {}
            total = active = reopened = escalated = 0
            for row in rows:
                n, status = row["total"], row["status"]
                total += n
                active += n if status not in ("CLOSED", "RESOLVED") else 0
                reopened += n if status in ("REOPENED_L2", "ESCALATED_DM") else 0
                escalated += n if status == "ESCALATED_DM" else 0
                for counts, key in ((by_department, row["department"]), (by_urgency, row["urgency"])):
                    counts[key] = counts.get(key, 0) + n

            desks = sorted({m.desk_queue for m in HAZARD_TO_DESK_MAP.values() if m.department == department})
            scoped_desks = "(" + ",".join("?" for _ in desks) + ")" if desks else "(NULL)"
            cur.execute(self.sql("""SELECT COUNT(*) AS total FROM p0_incidents
                LEFT JOIN p0_reviews ON incident=p0_master_id
                WHERE COALESCE(disposition,'active') NOT IN ('dismissed','resolved')"""
                + (" AND desk_queue IN " + scoped_desks if department else "")), tuple(desks))
            p0_count = cur.fetchone()["total"]
            dispatch_scope = (" WHERE case_id IN (SELECT case_id FROM master_cases WHERE department=?)"
                              + " OR queue_name IN " + scoped_desks) if department else ""
            cur.execute(self.sql("SELECT COUNT(*) AS total FROM dispatch_events" + dispatch_scope), (*args, *desks))
            dispatches = cur.fetchone()["total"]
        return {"total_master_cases": total, "active_master_cases": active, "reopened_l2_cases": reopened,
                "dm_escalated_cases": escalated, "p0_incidents": p0_count, "total_dispatches": dispatches,
                "by_department": by_department, "by_urgency": by_urgency}

    def list_p0_incidents(self, limit=100, department=None):
        queues = sorted({m.desk_queue for m in HAZARD_TO_DESK_MAP.values() if m.department == department})
        if department and not queues:
            return []
        scope = "AND desk_queue IN (" + ",".join("?" for _ in queues) + ")" if queues else ""
        with self.safety_cursor() as cur:
            cur.execute(self.sql(f"""
                SELECT p0_master_id,hazard_category,desk_queue,lat,lon,report_count,created_at,updated_at,
                       disposition,caption,field_report
                FROM p0_incidents LEFT JOIN p0_reviews r ON r.incident=p0_master_id
                LEFT JOIN p0_evidence e ON e.incident=p0_master_id
                WHERE COALESCE(disposition,'active') NOT IN ('dismissed','resolved') {scope}
                ORDER BY CASE hazard_category WHEN 'fire_or_gas_leak' THEN 3 WHEN 'live_electrical_wire' THEN 3 ELSE 2 END DESC,
                         created_at, p0_master_id LIMIT ?
            """), (*queues,limit))
            return [dict(row) for row in cur.fetchall()]

    def can_review_incident(self, incident, department):
        with self.safety_cursor() as cur:
            cur.execute(self.sql("SELECT desk_queue FROM p0_incidents WHERE p0_master_id=?"), (incident,))
            row = cur.fetchone()
            return row and any(m.department == department and m.desk_queue == row["desk_queue"] for m in HAZARD_TO_DESK_MAP.values())

    def visual_review(self, incident, disposition, operator=None, caption="", field_report=""):
        with self.safety_cursor() as cur:
            if disposition == "pending":
                cur.execute(self.sql("INSERT INTO p0_reviews VALUES (?,?) ON CONFLICT DO NOTHING"),(incident,disposition))
                cur.execute(self.sql("INSERT INTO p0_evidence VALUES (?,?,?) ON CONFLICT DO NOTHING"),
                            (incident, clean_input(caption)[0][:800], clean_input(field_report)[0][:800]))
                return True
            if disposition == "resolved":
                cur.execute(self.sql("""INSERT INTO p0_reviews (incident,disposition)
                    SELECT p0_master_id,'resolved' FROM p0_incidents WHERE p0_master_id=?
                    ON CONFLICT(incident) DO UPDATE SET disposition='resolved' WHERE p0_reviews.disposition='verified'"""), (incident,))
            else:
                cur.execute(self.sql("UPDATE p0_reviews SET disposition=? WHERE incident=? AND disposition='pending'"), (disposition,incident))
            if not cur.rowcount:
                return False
            cur.execute(self.sql("INSERT INTO audit_ledger VALUES (?, ?, ?, 'visual_review', ?, ?, ?)"),
                        ("REVIEW-"+disposition+"-"+incident,incident,incident,disposition,json.dumps({"operator":operator}),datetime.now(timezone.utc).isoformat()))
            return True
