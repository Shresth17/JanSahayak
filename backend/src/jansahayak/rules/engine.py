"""Node 6: Deterministic Rules Engine enforcing queue mapping, SLA caps, escalation, and audit tags."""

from __future__ import annotations

from typing import Any

from jansahayak.rules.ontology import get_hazard_desk_mapping, get_service_policy
from jansahayak.schemas.triage import RoutingDecision, UrgencyLevel
from jansahayak.urgency import MAX_DAILY_URGENCY_INCREMENT, normalize_initial_urgency_score
from jansahayak.storage.base import (
    DEFAULT_STARVATION_DAILY_INCREMENT,
    URGENCY_DEFAULT_SCORE,
    URGENCY_SLA_CAP,
    max_urgency,
    resolve_daily_increment,
    score_to_urgency_tier,
)


def evaluate_routing_rules(state: dict[str, Any]) -> RoutingDecision:
    """Apply deterministic departmental routing, SLA ceiling, and policy tags."""
    policy_tags: list[str] = []

    if state.get("is_p0_emergency"):
        hazard_cat = state.get("hazard_category")
        mapping = get_hazard_desk_mapping(hazard_cat)
        master_case_id = state.get("p0_master_id") or state.get("master_case_id") or "P0-UNASSIGNED"
        hazard_score = float(state.get("hazard_score") or 0.90)
        p0_score = normalize_initial_urgency_score("P0", max(90.0, hazard_score * 100.0))
        policy_tags.extend(["P0_EMERGENCY", "SLA_CAPPED_2H", "AUDIT_PRIORITY_1"])
        return RoutingDecision(
            queue_name=state.get("p0_desk_queue") or mapping.desk_queue,
            department=mapping.department,
            service=mapping.service,
            urgency="P0",
            urgency_score=p0_score,
            daily_urgency_escalation=True,
            daily_urgency_increment=MAX_DAILY_URGENCY_INCREMENT,
            escalation_reason="P0 life-safety hazard escalates if left unaddressed.",
            sla_hours=mapping.sla_hours,
            is_p0_emergency=True,
            escalation_level=max(2, int(state.get("escalation_level", 2))),
            policy_tags=policy_tags,
            master_case_id=master_case_id,
        )

    triage = dict(state.get("triage_output") or {})
    hitl = state.get("hitl_resolution") or {}
    if hitl.get("action") == "override":
        for field in ("department", "service", "urgency", "sla_hours", "ward_or_gp"):
            if hitl.get(field) is not None:
                triage[field] = hitl[field]
        policy_tags.append("HITL_OPERATOR_OVERRIDE")
    elif hitl:
        policy_tags.append("HITL_OPERATOR_CONFIRMED")

    if state.get("human_verified"):
        policy_tags.append("HUMAN_VERIFIED")

    department = str(triage.get("department") or "General Municipal Grievance")
    service = str(triage.get("service") or "general_civic_complaint")
    urgency: UrgencyLevel = triage.get("urgency") or "P2"
    urgency_score = float(triage.get("urgency_score") or URGENCY_DEFAULT_SCORE.get(urgency, 45.0))
    daily_esc = bool(triage.get("daily_urgency_escalation", False))
    daily_inc = resolve_daily_increment(daily_esc, float(triage.get("daily_urgency_increment") or 0.0))
    esc_reason = triage.get("escalation_reason")
    policy = get_service_policy(department, service)

    raw_sla = int(triage.get("sla_hours") or policy.default_sla_hours)

    case_action = state.get("case_action")
    if case_action in ("FOLD", "FAKE_CLOSURE") and hitl.get("action") != "override":
        master_urgency = state.get("master_urgency")
        master_score = state.get("master_urgency_score")
        master_sla = state.get("master_sla_hours")
        if master_urgency in URGENCY_SLA_CAP:
            urgency = master_urgency  # type: ignore[assignment]
        if master_score is not None:
            urgency_score = float(master_score)
        if master_sla is not None:
            raw_sla = min(raw_sla, int(master_sla))
        if state.get("daily_urgency_escalation") is not None:
            daily_esc = bool(state.get("daily_urgency_escalation"))
            daily_inc = resolve_daily_increment(
                daily_esc,
                float(state.get("daily_urgency_increment") or 0.0),
            )
            esc_reason = state.get("escalation_reason") or esc_reason

    if not daily_esc and not esc_reason:
        esc_reason = (
            f"Default anti-starvation daily aging (+{DEFAULT_STARVATION_DAILY_INCREMENT}/day while unseen)."
        )

    urgency_score = min(100.0, max(1.0, round(urgency_score, 2)))
    urgency = max_urgency(urgency, score_to_urgency_tier(urgency_score))  # type: ignore[assignment]

    sla_cap = URGENCY_SLA_CAP.get(urgency, 72)
    enforced_sla = min(raw_sla, sla_cap)

    escalation_level = int(state.get("escalation_level") or 0)
    if case_action == "FAKE_CLOSURE":
        escalation_level = max(2, escalation_level)
        enforced_sla = min(enforced_sla, 12)
        policy_tags.extend(["FAKE_CLOSURE_RECURRENCE", "L2_ESCALATION", "DM_AUDIT_NOTIFIED"])
    elif case_action == "FOLD":
        policy_tags.append("FOLDED_TO_MASTER_CASE")
        if state.get("urgency_escalated"):
            policy_tags.append("CORROBORATION_URGENCY_ESCALATED")
        if state.get("corroborated_new_citizen") is False:
            policy_tags.append("REPEAT_SAME_CITIZEN_NO_BOOST")
    else:
        policy_tags.append("NEW_MASTER_CASE")

    if daily_esc:
        policy_tags.append("DAILY_AGING_ENABLED")
    else:
        policy_tags.append("ANTI_STARVATION_AGING")

    master_case_id = str(state.get("master_case_id") or "CASE-UNASSIGNED")
    return RoutingDecision(
        queue_name=policy.queue_name,
        department=department,
        service=service,
        urgency=urgency,
        urgency_score=urgency_score,
        daily_urgency_escalation=daily_esc,
        daily_urgency_increment=daily_inc,
        escalation_reason=esc_reason,
        sla_hours=enforced_sla,
        is_p0_emergency=False,
        escalation_level=escalation_level,
        policy_tags=policy_tags,
        master_case_id=master_case_id,
    )
