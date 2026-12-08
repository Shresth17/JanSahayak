"""Node 5 (HITL Operator Interrupt), Node 6 (Rules Engine), and Node 7 (Dispatch & Analytics)."""

from __future__ import annotations

import uuid
from typing import Any

from langgraph.types import interrupt

from jansahayak.rules.severity import decision_evidence
from jansahayak.config import Settings
from jansahayak.rules.engine import evaluate_routing_rules
from jansahayak.schemas.triage import DispatchReceipt
from jansahayak.state import AgentState
from jansahayak.storage.base import CaseRepository


def make_confidence_gate_router(settings: Settings):
    """Decision D_Conf: human_verified OR (Conf >= 0.85, Clear Jurisdiction & No Unresolved Conflict)?"""

    def route_confidence_gate(state: AgentState) -> str:
        if state.get("human_verified"):
            return "rules_engine"
        triage = state.get("triage_output") or {}
        conf = float(triage.get("confidence") or 0.0)
        jurisdiction_clear = bool(triage.get("jurisdiction_clear"))
        unresolved_conflicts = [c for c in (state.get("modality_conflicts") or []) if not c.get("resolved")]

        if "instruction_filtered" in (state.get("guardrail_flags") or []):
            return "hitl_operator"
        if conf >= settings.confidence_threshold and jurisdiction_clear and not unresolved_conflicts:
            return "rules_engine"
        return "hitl_operator"

    return route_confidence_gate


def make_hitl_operator_node(repo: CaseRepository):
    """Node 5: HITL Operator Interrupt -> Officer UI confirm/override & log correction."""

    def hitl_operator(state: AgentState) -> dict[str, Any]:
        triage = state.get("triage_output") or {}
        conflicts = state.get("modality_conflicts") or []

        officer_decision = interrupt(
            {
                "interrupt_type": "HITL_OPERATOR",
                "thread_id": state.get("thread_id"),
                "master_case_id": state.get("master_case_id"),
                "case_action": state.get("case_action"),
                "triage_output": triage,
                "modality_conflicts": conflicts,
                "canonical": state.get("canonical"),
            }
        )

        decision = dict(officer_decision) if isinstance(officer_decision, dict) else {"action": "confirm"}
        updated_conflicts = []
        resolve_flag = bool(decision.get("resolve_conflict", True))
        for c in conflicts:
            item = dict(c)
            if resolve_flag:
                item["resolved"] = True
            updated_conflicts.append(item)

        if decision.get("action") == "override":
            from jansahayak.schemas.triage import TriageOutput
            triage = TriageOutput.model_validate({**triage, **{k: decision[k] for k in
                ("department", "service", "urgency", "sla_hours", "ward_or_gp") if decision.get(k) is not None}}).model_dump()
        repo.log_triage_correction(
            thread_id=str(state.get("thread_id")),
            stage="HITL_OPERATOR",
            original_json=triage,
            corrected_json=decision,
            notes=decision.get("notes"),
        )

        return {
            "triage_output": triage,
            "hitl_resolution": decision,
            "modality_conflicts": updated_conflicts,
            "human_verified": True,
            "status": "RESUMED_HITL_OPERATOR",
            "audit_log": [
                {
                    "node": "hitl_operator",
                    "action": decision.get("action", "confirm"),
                    "operator_id": decision.get("operator_id"),
                }
            ],
        }

    return hitl_operator


def make_rules_engine_node(repo: CaseRepository):
    """Node 6: Deterministic Rules Engine -> Queue, SLA, Policy & Audit Ledger."""

    def rules_engine(state: AgentState) -> dict[str, Any]:
        decision = evaluate_routing_rules(state)
        if not decision.is_p0_emergency:
            repo.assign_case_queue(
                case_id=decision.master_case_id,
                queue_name=decision.queue_name,
                sla_hours=decision.sla_hours,
                escalation_level=decision.escalation_level,
            )

        repo.append_audit_ledger(
            thread_id=str(state.get("thread_id")),
            case_id=decision.master_case_id,
            node_name="rules_engine",
            action="ROUTING_ENFORCED",
            details=decision.model_dump(),
        )

        return {
            "routing_decision": decision.model_dump(),
            "escalation_level": decision.escalation_level,
            "audit_log": [
                {
                    "node": "rules_engine",
                    "queue_name": decision.queue_name,
                    "sla_hours": decision.sla_hours,
                    "policy_tags": decision.policy_tags,
                }
            ],
        }

    return rules_engine


def make_dispatch_analytics_node(repo: CaseRepository):
    """Node 7: Dispatch & Analytics Action -> Push alert, citizen receipt / 112 warning, dashboards."""

    def dispatch_analytics(state: AgentState) -> dict[str, Any]:
        routing = state.get("routing_decision") or {}
        is_p0 = bool(routing.get("is_p0_emergency"))
        case_id = str(routing.get("master_case_id") or state.get("master_case_id"))
        queue_name = str(routing.get("queue_name") or "QUEUE_GENERAL_HELPDESK")
        sla_hours = int(routing.get("sla_hours") or 48)
        esc_level = int(routing.get("escalation_level") or 0)
        unique_count = int(state.get("unique_reporter_count") or 1)
        priority_score = float(state.get("priority_score") or 1.0)

        dispatch_id = f"DSP-{uuid.uuid4().hex[:10].upper()}"
        ticket_id = f"TKT-{uuid.uuid4().hex[:8].upper()}"

        if is_p0:
            msg = (
                f"EMERGENCY ALERT ({case_id}): Dispatched immediately to {queue_name} "
                f"(SLA {sla_hours}h). Stay clear of the hazard and call 112 if anyone is in immediate danger."
            )
        elif state.get("case_action") == "FAKE_CLOSURE":
            msg = (
                f"Grievance {ticket_id} linked to Master Case {case_id} and REOPENED at L{esc_level} Escalation "
                f"with DM Audit notification. Queue: {queue_name} (SLA {sla_hours}h)."
            )
        elif state.get("case_action") == "FOLD":
            if state.get("corroborated_new_citizen") is False:
                msg = (
                    f"Your repeat report has been linked to active Master Case {case_id} "
                    f"({unique_count} unique citizens corroborated; priority unchanged for repeat submission). "
                    f"Queue: {queue_name} (Urgency {routing.get('urgency')}, SLA {sla_hours}h)."
                )
            else:
                msg = (
                    f"Grievance {ticket_id} merged into active Master Case {case_id} "
                    f"({unique_count} unique citizens corroborated). Queue: {queue_name} (Urgency {routing.get('urgency')}, SLA {sla_hours}h)."
                )
        else:
            msg = (
                f"Grievance {ticket_id} registered as Master Case {case_id}. "
                f"Assigned to {queue_name} with SLA {sla_hours}h."
            )

        receipt = DispatchReceipt(
            dispatch_id=dispatch_id,
            ticket_id=ticket_id,
            master_case_id=case_id,
            queue_name=queue_name,
            is_p0_emergency=is_p0,
            urgency=routing.get("urgency") or "P2",
            urgency_score=float(routing.get("urgency_score") or 45.0),
            daily_urgency_escalation=bool(routing.get("daily_urgency_escalation", False)),
            daily_urgency_increment=float(routing.get("daily_urgency_increment") or 0.0),
            escalation_level=esc_level,
            citizen_message=msg,
            emergency_112_warning=is_p0,
            unique_reporter_count=unique_count,
            priority_score=priority_score,
            dashboard_updated=True,
            metadata={
                "decision": decision_evidence(state),
                "department": routing.get("department"),
                "service": routing.get("service"),
                "urgency": routing.get("urgency"),
                "urgency_score": routing.get("urgency_score"),
                "daily_urgency_escalation": routing.get("daily_urgency_escalation", False),
                "daily_urgency_increment": routing.get("daily_urgency_increment", 0.0),
                "escalation_reason": routing.get("escalation_reason"),
                "policy_tags": routing.get("policy_tags", []),
                "case_action": state.get("case_action"),
                "noted_points": state.get("noted_points") or [],
                "confidence": (state.get("triage_output") or {}).get("confidence"),
                "jurisdiction_clear": (state.get("triage_output") or {}).get("jurisdiction_clear"),
                "needs_post_dispatch_followup": bool(
                    (state.get("intake_evaluation") or {}).get("needs_post_dispatch_followup")
                ),
                "recommended_followup_prompt": (
                    (state.get("intake_evaluation") or {}).get("recommended_followup_prompt")
                ),
            },
        )

        repo.save_dispatch_event(
            dispatch_id=dispatch_id,
            thread_id=str(state.get("thread_id")),
            case_id=case_id,
            queue_name=queue_name,
            is_p0=is_p0,
            receipt=receipt.model_dump(),
            report_id=state.get("case_report_id"),
        )
        repo.append_audit_ledger(
            thread_id=str(state.get("thread_id")),
            case_id=case_id,
            node_name="dispatch_analytics",
            action="TICKETED_AND_DISPATCHED",
            details={"dispatch_id": dispatch_id, "ticket_id": ticket_id, "queue_name": queue_name, "is_p0": is_p0},
        )

        return {
            "dispatch_result": receipt.model_dump(),
            "status": "TICKETED",
            "audit_log": [{"node": "dispatch_analytics", "dispatch_id": dispatch_id, "ticket_id": ticket_id}],
        }

    return dispatch_analytics
