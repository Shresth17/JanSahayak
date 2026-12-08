"""LangGraph shared state definition for JanSahayak Civic Grievance Agent."""

from __future__ import annotations

import operator
from typing import Annotated, Any, Literal, TypedDict


class AgentState(TypedDict, total=False):
    parent_thread_id: str
    guardrail_flags: list[str]
    redirect_card: dict[str, Any]
    redactions: int
    # Conversation & identity
    thread_id: str
    turn: int
    citizen_hash: str
    channel: str

    # Payloads (Node 1 handles Raw on Turn 1, Delta-Only on Turn 2)
    raw_payload: dict[str, Any]
    delta_payload: dict[str, Any] | None
    active_modalities: list[str]

    # Parallel modality agent outputs
    audio_result: dict[str, Any] | None
    vision_result: dict[str, Any] | None
    text_result: dict[str, Any] | None

    # Node 2: Cross-Modal Fusion
    canonical: dict[str, Any]
    modality_conflicts: list[dict[str, Any]]
    hazard_score: float
    hazard_category: str | None

    # Emergency Fast-Path
    is_p0_emergency: bool
    p0_master_id: str | None
    p0_desk_queue: str | None

    # Active Clarification Interrupt / Multi-turn Conversational Intake
    clarify_retries: int
    clarification_prompt: str | None
    clarification_prompt_i18n: dict[str, str] | None
    clarification_missing_slots: list[str]
    conversation_history: list[dict[str, str]]
    noted_points: list[str]
    intake_evaluation: dict[str, Any] | None
    pending_multi_issues: list[dict[str, Any]]
    additional_outcomes: list[dict[str, Any]]

    # Node 3: Semantic Triage + Bounded Self-Correction + HITL Triage
    triage_raw_json: str | None
    triage_output: dict[str, Any] | None
    triage_error: str | None
    json_retries: int
    human_verified: bool

    # Node 4: Geo-Semantic Radar & Case Actions
    embedding: list[float]
    radar_match: dict[str, Any] | None
    case_action: Literal["FOLD", "FAKE_CLOSURE", "NEW_CASE", "P0_FAST_PATH"] | None
    case_report_id: str
    master_case_id: str | None
    unique_reporter_count: int
    priority_score: float
    escalation_level: int
    master_urgency: str | None
    master_urgency_score: float | None
    master_sla_hours: int | None
    daily_urgency_escalation: bool
    daily_urgency_increment: float
    escalation_reason: str | None
    corroborated_new_citizen: bool
    urgency_escalated: bool

    # Node 5: HITL Operator Interrupt
    hitl_resolution: dict[str, Any] | None

    # Node 6 & 7: Rules Engine & Dispatch
    routing_decision: dict[str, Any] | None
    dispatch_result: dict[str, Any] | None
    status: str

    # Append-only audit log across nodes
    audit_log: Annotated[list[dict[str, Any]], operator.add]
