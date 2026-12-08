"""Node 4: Geo-Semantic Radar Node and Case Deduplication / Fake-Closure / Creation."""

from __future__ import annotations

from typing import Any

from jansahayak.adapters.base import AdapterBundle
from jansahayak.rules.severity import decision_evidence
from jansahayak.config import Settings
from jansahayak.rules.ontology import get_dynamic_radar_radius
from jansahayak.state import AgentState
from jansahayak.reports import submission_details, submission_report_id
from jansahayak.storage.base import CaseRepository, MasterAlreadyClosedError


def make_geo_semantic_radar_node(settings: Settings, adapters: AdapterBundle, repo: CaseRepository):
    """Node 4: Query pgvector + PostGIS (Dept + Service + 30d window + dynamic radius / Ward fallback)."""

    def geo_semantic_radar(state: AgentState) -> dict[str, Any]:
        canonical = state.get("canonical") or {}
        triage = state.get("triage_output") or {}

        department = str(triage.get("department"))
        service = str(triage.get("service"))
        summary = str(triage.get("issue_summary") or canonical.get("merged_description") or "")
        landmark = canonical.get("landmark") or ""
        embed_text = f"{department} {service} {summary} {landmark}".strip()
        embedding = adapters.embeddings.embed(embed_text)

        loc = canonical.get("location")
        lat = float(loc["lat"]) if loc else None
        lon = float(loc["lon"]) if loc else None
        ward = triage.get("ward_or_gp") or canonical.get("ward_or_gp")

        radius_m = get_dynamic_radar_radius(department, service)
        match = repo.search_geo_semantic(
            embedding=embedding,
            department=department,
            service=service,
            lat=lat,
            lon=lon,
            ward_or_gp=ward,
            radius_m=radius_m,
            window_days=settings.radar_window_days,
            active_gps_threshold=settings.geo_active_threshold,
            active_no_gps_threshold=settings.geo_no_gps_threshold,
            closed_threshold=settings.geo_closed_threshold,
        )

        return {
            "embedding": embedding,
            "radar_match": match.model_dump(),
            "audit_log": [
                {
                    "node": "geo_semantic_radar",
                    "match_status": match.match_status,
                    "similarity": match.similarity_score,
                    "matched_case_id": match.matched_case_id,
                    "used_gps": match.used_gps,
                    "radius_m": radius_m,
                }
            ],
        }

    return geo_semantic_radar


def route_geo_match(state: AgentState) -> str:
    """Decision D_Match: Geo-Semantic Match Status?"""
    match = state.get("radar_match") or {}
    status = match.get("match_status")
    if status == "ACTIVE_MATCH":
        return "fold_case"
    if status == "CLOSED_RECURRENCE":
        return "fake_closure"
    return "create_case"


def make_fold_case_node(settings: Settings, repo: CaseRepository):
    """Fold to Active Master Case: Upsert unique (case_id, citizen_hash) & apply capped log boost."""

    def fold_case(state: AgentState) -> dict[str, Any]:
        match = state.get("radar_match") or {}
        case_id = str(match["matched_case_id"])
        citizen_hash = str(state.get("citizen_hash"))
        triage = state.get("triage_output") or {}
        summary = str(triage.get("issue_summary") or "")
        report_id = submission_report_id(state, summary)
        try:
            res = repo.fold_to_master_case(
                case_id=case_id,
                citizen_hash=citizen_hash,
                alpha=settings.priority_boost_alpha,
                cap=settings.priority_boost_cap,
                incoming_urgency=triage.get("urgency"),
                incoming_urgency_score=triage.get("urgency_score"),
                p2_threshold=settings.corroboration_p2_threshold,
                p1_threshold=settings.corroboration_p1_threshold,
                p0_threshold=settings.corroboration_p0_threshold,
                report_id=report_id,
                report_summary=summary,
                report_details=submission_details(state),
            )
        except MasterAlreadyClosedError:
            # The officer closed the case after radar read it. Apply the closed-match threshold.
            if match.get("similarity_score", 0) >= settings.geo_closed_threshold:
                return make_fake_closure_node(settings, repo)(state)
            return make_create_case_node(repo)(state)
        return {
            "case_action": "FOLD",
            "master_case_id": case_id,
            "case_report_id": report_id,
            "unique_reporter_count": res.unique_reporter_count,
            "priority_score": res.priority_score,
            "escalation_level": res.escalation_level,
            "master_urgency": res.urgency,
            "master_urgency_score": res.urgency_score,
            "master_sla_hours": res.sla_hours,
            "daily_urgency_escalation": res.daily_urgency_escalation,
            "daily_urgency_increment": res.daily_urgency_increment,
            "escalation_reason": res.escalation_reason,
            "corroborated_new_citizen": res.is_new_citizen,
            "urgency_escalated": res.urgency_escalated,
            "audit_log": [
                {
                    "node": "fold_case",
                    "master_case_id": case_id,
                    "unique_reporter_count": res.unique_reporter_count,
                    "priority_score": res.priority_score,
                    "urgency": res.urgency,
                    "urgency_score": res.urgency_score,
                    "is_new_citizen": res.is_new_citizen,
                    "urgency_escalated": res.urgency_escalated,
                }
            ],
        }

    return fold_case


def make_fake_closure_node(settings: Settings, repo: CaseRepository):
    """Flag Fake-Closure Recurrence: Re-open at L2 Escalation & notify DM Audit Feed."""

    def fake_closure(state: AgentState) -> dict[str, Any]:
        match = state.get("radar_match") or {}
        case_id = str(match["matched_case_id"])
        citizen_hash = str(state.get("citizen_hash"))
        triage = state.get("triage_output") or {}
        summary = str(triage.get("issue_summary") or "")
        report_id = submission_report_id(state, summary)
        res = repo.reopen_fake_closure(
            case_id=case_id,
            citizen_hash=citizen_hash,
            reason=str(triage.get("issue_summary") or "Recurrent citizen report within 30d of closure"),
            alpha=settings.priority_boost_alpha,
            cap=settings.priority_boost_cap,
            incoming_urgency=triage.get("urgency"),
            incoming_urgency_score=triage.get("urgency_score"),
            p2_threshold=settings.corroboration_p2_threshold,
            p1_threshold=settings.corroboration_p1_threshold,
            p0_threshold=settings.corroboration_p0_threshold,
            report_id=report_id,
            report_summary=summary,
            report_details=submission_details(state),
        )
        return {
            "case_action": "FAKE_CLOSURE",
            "master_case_id": case_id,
            "case_report_id": report_id,
            "unique_reporter_count": res.unique_reporter_count,
            "priority_score": res.priority_score,
            "escalation_level": res.escalation_level,
            "master_urgency": res.urgency,
            "master_urgency_score": res.urgency_score,
            "master_sla_hours": res.sla_hours,
            "daily_urgency_escalation": res.daily_urgency_escalation,
            "daily_urgency_increment": res.daily_urgency_increment,
            "escalation_reason": res.escalation_reason,
            "corroborated_new_citizen": res.is_new_citizen,
            "urgency_escalated": res.urgency_escalated,
            "audit_log": [
                {
                    "node": "fake_closure",
                    "master_case_id": case_id,
                    "escalation_level": res.escalation_level,
                    "urgency": res.urgency,
                    "urgency_score": res.urgency_score,
                    "is_new_citizen": res.is_new_citizen,
                    "dm_audit_notified": True,
                }
            ],
        }

    return fake_closure


def make_create_case_node(repo: CaseRepository):
    """Create New Master Case: Persist vector, PostGIS/geo coordinates & case metadata."""

    def create_case(state: AgentState) -> dict[str, Any]:
        canonical = state.get("canonical") or {}
        triage = state.get("triage_output") or {}
        loc = canonical.get("location")
        lat = float(loc["lat"]) if loc else None
        lon = float(loc["lon"]) if loc else None
        ward = triage.get("ward_or_gp") or canonical.get("ward_or_gp")

        report_id = submission_report_id(state, str(triage["issue_summary"]))
        case_id, unique_count, priority, stored_score = repo.create_master_case(
            citizen_hash=str(state.get("citizen_hash")),
            department=str(triage["department"]),
            service=str(triage["service"]),
            issue_summary=str(triage["issue_summary"]),
            urgency=str(triage["urgency"]),
            sla_hours=int(triage["sla_hours"]),
            ward_or_gp=ward,
            lat=lat,
            lon=lon,
            embedding=list(state.get("embedding") or []),
            urgency_score=triage.get("urgency_score"),
            daily_urgency_escalation=bool(triage.get("daily_urgency_escalation", False)),
            daily_urgency_increment=float(triage.get("daily_urgency_increment") or 0.0),
            escalation_reason=triage.get("escalation_reason"),
            metadata={
                "severity": triage.get("severity_signals", {}),
                "decision": decision_evidence(state),
                "landmark": canonical.get("landmark"),
                "languages": canonical.get("detected_languages"),
                "channel": state.get("channel"),
            },
            report_id=report_id,
            report_details=submission_details(state),
        )
        return {
            "case_action": "NEW_CASE",
            "master_case_id": case_id,
            "case_report_id": report_id,
            "unique_reporter_count": unique_count,
            "priority_score": priority,
            "escalation_level": 0,
            "master_urgency": str(triage["urgency"]),
            "master_urgency_score": stored_score,
            "master_sla_hours": int(triage["sla_hours"]),
            "daily_urgency_escalation": bool(triage.get("daily_urgency_escalation", False)),
            "daily_urgency_increment": float(triage.get("daily_urgency_increment") or 0.0),
            "escalation_reason": triage.get("escalation_reason"),
            "corroborated_new_citizen": True,
            "urgency_escalated": False,
            "audit_log": [{"node": "create_case", "master_case_id": case_id, "urgency_score": stored_score}],
        }

    return create_case
