"""P0 Emergency Fast-Path decision & node + Active Clarification Interrupt."""

from __future__ import annotations

from typing import Any

from langgraph.types import interrupt

from jansahayak.config import Settings
from jansahayak.rules.ontology import get_hazard_desk_mapping
from jansahayak.state import AgentState
from jansahayak.storage.base import CaseRepository


def make_hazard_router(settings: Settings):
    """Decision D_Hazard: High Hazard >= 0.85 & Valid Location?"""

    def route_hazard_check(state: AgentState) -> str:
        canonical = state.get("canonical") or {}
        hazard_score = float(state.get("hazard_score") or 0.0)
        has_gps = canonical.get("location") is not None
        if hazard_score >= settings.hazard_p0_threshold and has_gps:
            return "p0_fast_path"
        return "check_completeness"

    return route_hazard_check


def make_p0_fast_path_node(settings: Settings, repo: CaseRepository):
    """P0 Emergency Fast-Path: PostGIS P0 Dedup (200m/2h), Mint/Attach P0 Master ID, Desk Map."""

    def p0_fast_path(state: AgentState) -> dict[str, Any]:
        canonical = state.get("canonical") or {}
        loc = canonical["location"]
        lat, lon = float(loc["lat"]), float(loc["lon"])
        hazard_cat = state.get("hazard_category") or "p0_general_emergency"
        mapping = get_hazard_desk_mapping(hazard_cat)

        p0_master_id, attached, report_count = repo.find_or_create_p0(
            citizen_hash=str(state.get("citizen_hash")),
            hazard_category=mapping.hazard_category,
            desk_queue=mapping.desk_queue,
            lat=lat,
            lon=lon,
            radius_m=settings.p0_dedup_radius_m,
            window_hours=settings.p0_dedup_window_hours,
        )

        repo.append_audit_ledger(
            thread_id=str(state.get("thread_id")),
            case_id=p0_master_id,
            node_name="p0_fast_path",
            action="P0_ATTACHED" if attached else "P0_MINTED",
            details={"hazard_category": mapping.hazard_category, "desk_queue": mapping.desk_queue, "report_count": report_count},
        )

        return {
            "is_p0_emergency": True,
            "p0_master_id": p0_master_id,
            "p0_desk_queue": mapping.desk_queue,
            "master_case_id": p0_master_id,
            "case_action": "P0_FAST_PATH",
            "unique_reporter_count": report_count,
            "escalation_level": 2,
            "audit_log": [
                {
                    "node": "p0_fast_path",
                    "p0_master_id": p0_master_id,
                    "attached_existing": attached,
                    "desk_queue": mapping.desk_queue,
                }
            ],
        }

    return p0_fast_path


def make_completeness_router(settings: Settings):
    """Decision D_Complete: Slots Complete & Modalities Consistent? (Max 1 clarify turn)."""

    def route_completeness_check(state: AgentState) -> str:
        canonical = state.get("canonical") or {}
        missing = canonical.get("missing_slots") or []
        conflicts = [c for c in (state.get("modality_conflicts") or []) if not c.get("resolved")]
        retries = int(state.get("clarify_retries") or 0)

        if (missing or conflicts) and retries < settings.max_clarify_turns:
            return "active_clarification"
        return "semantic_triage"

    return route_completeness_check


def active_clarification_node(state: AgentState) -> dict[str, Any]:
    """Active Clarification Interrupt: send targeted follow-up and pause for citizen reply (max 1 turn)."""
    canonical = state.get("canonical") or {}
    missing = canonical.get("missing_slots") or []
    conflicts = [c for c in (state.get("modality_conflicts") or []) if not c.get("resolved")]

    prompts: list[str] = []
    if "location_or_ward" in missing:
        prompts.append("Please share your GPS location pin or Ward/Gram Panchayat name so we can route this to the right office.")
    if "issue_description" in missing:
        prompts.append("Please describe the civic issue briefly via text, voice note, or photo.")
    for c in conflicts:
        if c["conflict_type"] == "location_exif_mismatch":
            prompts.append("Your photo's GPS differs from your pinned location. Which location should we use?")
        elif c["conflict_type"] == "issue_mismatch":
            prompts.append("Your uploaded photo and text seem to describe different issues. Please clarify which issue needs action.")

    prompt_text = " ".join(prompts) if prompts else "Please provide additional details to complete your report."

    citizen_reply = interrupt(
        {
            "interrupt_type": "ACTIVE_CLARIFICATION",
            "thread_id": state.get("thread_id"),
            "prompt": prompt_text,
            "missing_slots": missing,
            "unresolved_conflicts": conflicts,
        }
    )

    return {
        "clarify_retries": int(state.get("clarify_retries") or 0) + 1,
        "clarification_prompt": prompt_text,
        "clarification_missing_slots": missing,
        "delta_payload": citizen_reply if isinstance(citizen_reply, dict) else {"text": str(citizen_reply)},
        "status": "RESUMED_CLARIFICATION",
        "audit_log": [{"node": "active_clarification", "prompt": prompt_text}],
    }
