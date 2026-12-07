"""Node 6: Deterministic Rules Engine enforcing queue mapping, SLA caps, escalation, and audit tags."""

from __future__ import annotations

from typing import Any

from jansahayak.rules.ontology import get_hazard_desk_mapping, get_service_policy
from jansahayak.schemas.triage import RoutingDecision, UrgencyLevel

_URGENCY_SLA_CAP: dict[UrgencyLevel, int] = {
    "P0": 2,
    "P1": 24,
    "P2": 72,
    "P3": 168,
}


def evaluate_routing_rules(state: dict[str, Any]) -> RoutingDecision:
    """Apply deterministic departmental routing, SLA ceiling, and policy tags."""
    policy_tags: list[str] = []

    if state.get("is_p0_emergency"):
        hazard_cat = state.get("hazard_category")
        mapping = get_hazard_desk_mapping(hazard_cat)
        master_case_id = state.get("p0_master_id") or state.get("master_case_id") or "P0-UNASSIGNED"
        policy_tags.extend(["P0_EMERGENCY", "SLA_CAPPED_2H", "AUDIT_PRIORITY_1"])
        return RoutingDecision(
            queue_name=state.get("p0_desk_queue") or mapping.desk_queue,
            department=mapping.department,
            service=mapping.service,
            urgency="P0",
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
    policy = get_service_policy(department, service)

    raw_sla = int(triage.get("sla_hours") or policy.default_sla_hours)
    sla_cap = _URGENCY_SLA_CAP.get(urgency, 72)
    enforced_sla = min(raw_sla, sla_cap)

    escalation_level = int(state.get("escalation_level") or 0)
    case_action = state.get("case_action")
    if case_action == "FAKE_CLOSURE":
        escalation_level = max(2, escalation_level)
        enforced_sla = min(enforced_sla, 12)
        policy_tags.extend(["FAKE_CLOSURE_RECURRENCE", "L2_ESCALATION", "DM_AUDIT_NOTIFIED"])
    elif case_action == "FOLD":
        policy_tags.append("FOLDED_TO_MASTER_CASE")
    else:
        policy_tags.append("NEW_MASTER_CASE")

    master_case_id = str(state.get("master_case_id") or "CASE-UNASSIGNED")
    return RoutingDecision(
        queue_name=policy.queue_name,
        department=department,
        service=service,
        urgency=urgency,
        sla_hours=enforced_sla,
        is_p0_emergency=False,
        escalation_level=escalation_level,
        policy_tags=policy_tags,
        master_case_id=master_case_id,
    )
