"""Node 3: Semantic Triage Agent, Bounded Self-Correction, and Manual Triage HITL Interrupt."""

from __future__ import annotations

import json
from typing import Any

from langgraph.types import interrupt
from pydantic import ValidationError

from jansahayak.adapters.base import AdapterBundle
from jansahayak.rules.severity import ground_triage, assess
from jansahayak.privacy import mask_pii
from jansahayak.config import Settings
from jansahayak.schemas.triage import TriageOutput
from jansahayak.state import AgentState
from jansahayak.storage.base import CaseRepository


def make_semantic_triage_node(adapters: AdapterBundle):
    """Node 3: Local LLM -> Strict Pydantic JSON (Service, Dept, Urgency, SLA, Confidence)."""

    def semantic_triage(state: AgentState) -> dict[str, Any]:
        canonical = state.get("canonical") or {}
        retry_error = state.get("triage_error")
        attempt = int(state.get("json_retries") or 0)

        raw_json = adapters.triage_llm.generate_triage_json(
            canonical=canonical,
            retry_error=retry_error,
            attempt=attempt,
        )

        raw_json = mask_pii(raw_json)[0]
        try:
            parsed = TriageOutput.model_validate_json(raw_json)
            grounded = ground_triage(parsed.model_dump(), state)
            return {
                "triage_raw_json": raw_json,
                "triage_output": grounded,
                "triage_error": None,
                "audit_log": [
                    {
                        "node": "semantic_triage",
                        "valid": True,
                        "attempt": attempt,
                        "department": parsed.department,
                        "service": parsed.service,
                        "confidence": grounded["confidence"],
                        "urgency": grounded["urgency"],
                        "urgency_score": grounded["urgency_score"],
                        "daily_urgency_increment": grounded["daily_urgency_increment"],
                    }
                ],
            }
        except (ValidationError, json.JSONDecodeError, ValueError) as exc:
            return {
                "triage_raw_json": raw_json,
                "triage_output": None,
                "triage_error": str(exc),
                "audit_log": [
                    {
                        "node": "semantic_triage",
                        "valid": False,
                        "attempt": attempt,
                        "error": str(exc)[:300],
                    }
                ],
            }

    return semantic_triage


def make_json_validation_router(settings: Settings):
    """Decision D_JSON: Valid Strict Pydantic JSON? (Self-correct max 2 retries, else HITL Triage)."""

    def route_json_validation(state: AgentState) -> str:
        if state.get("triage_output") is not None:
            return "geo_semantic_radar"
        retries = int(state.get("json_retries") or 0)
        if retries < settings.max_json_retries:
            return "self_correction"
        return "hitl_triage"

    return route_json_validation


def self_correction_node(state: AgentState) -> dict[str, Any]:
    """Bounded Self-Correction: increment retry count and pass Pydantic error back to agent."""
    next_retry = int(state.get("json_retries") or 0) + 1
    return {
        "json_retries": next_retry,
        "audit_log": [{"node": "self_correction", "retry_number": next_retry}],
    }


def make_hitl_triage_node(repo: CaseRepository):
    """Manual Triage Interrupt (HITL): operator supplies valid Triage JSON, human_verified=True."""

    def hitl_triage(state: AgentState) -> dict[str, Any]:
        payload = interrupt(
            {
                "interrupt_type": "HITL_TRIAGE",
                "thread_id": state.get("thread_id"),
                "canonical": state.get("canonical"),
                "last_raw_json": state.get("triage_raw_json"),
                "validation_error": state.get("triage_error"),
                "retries_exhausted": state.get("json_retries"),
            }
        )

        triage_dict = payload.get("triage_json") if isinstance(payload, dict) else {}
        parsed = TriageOutput.model_validate(triage_dict)
        parsed.severity_signals = assess((state.get("canonical") or {}).get("merged_description", ""))

        repo.log_triage_correction(
            thread_id=str(state.get("thread_id")),
            stage="HITL_TRIAGE",
            original_json={"raw": state.get("triage_raw_json"), "error": state.get("triage_error")},
            corrected_json=parsed.model_dump(),
            notes=payload.get("notes") if isinstance(payload, dict) else None,
        )

        return {
            "triage_output": parsed.model_dump(),
            "triage_error": None,
            "human_verified": True,
            "status": "RESUMED_HITL_TRIAGE",
            "audit_log": [
                {
                    "node": "hitl_triage",
                    "human_verified": True,
                    "department": parsed.department,
                    "service": parsed.service,
                }
            ],
        }

    return hitl_triage
