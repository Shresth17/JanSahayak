"""Strict domain output schemas for Fusion, Triage, Geo-Radar, Rules, and Dispatch."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator, model_validator
from jansahayak.schemas.payload import GeoLocation
from jansahayak.urgency import MAX_DAILY_URGENCY_INCREMENT, normalize_initial_urgency_score


UrgencyLevel = Literal["P0", "P1", "P2", "P3"]


class ModalityConflict(BaseModel):
    conflict_type: Literal["issue_mismatch", "location_exif_mismatch", "urgency_mismatch"]
    description: str
    severity: Literal["low", "medium", "high"] = "medium"
    resolved: bool = False


class AudioExtraction(BaseModel):
    pii_redacted_count: int = 0
    low_clarity: bool = False
    transcript: str
    detected_language: str = "en"
    intent: str = "report_grievance"
    urgency_signal: float = Field(default=0.3, ge=0.0, le=1.0)
    extracted_issue: str | None = None


class VisionExtraction(BaseModel):
    is_civic_image: bool = True
    is_safe_content: bool = True
    caption: str
    detected_issue: str | None = None
    hazard_score: float = Field(default=0.0, ge=0.0, le=1.0)
    hazard_category: str | None = None
    exif_location: GeoLocation | None = None


class TextExtraction(BaseModel):
    cleaned_text: str
    detected_language: str = "en"
    pii_redacted_count: int = 0


class CanonicalIntake(BaseModel):
    """Canonical JSON produced by Node 2 (Cross-Modal Fusion Node)."""

    merged_description: str = ""
    detected_languages: list[str] = Field(default_factory=list)
    primary_issue_hint: str | None = None
    location: GeoLocation | None = None
    exif_location: GeoLocation | None = None
    ward_or_gp: str | None = None
    landmark: str | None = None
    hazard_score: float = Field(default=0.0, ge=0.0, le=1.0)
    hazard_category: str | None = None
    modality_conflicts: list[ModalityConflict] = Field(default_factory=list)
    missing_slots: list[str] = Field(default_factory=list)
    has_valid_location: bool = False
    noted_points: list[str] = Field(default_factory=list)
    has_actionable_issue: bool = False


class TriageOutput(BaseModel):
    """Strict Pydantic JSON output required from Node 3 (Semantic Triage Agent)."""

    severity_signals: dict[str, dict[str, Any]] = Field(default_factory=dict)
    service: str = Field(..., min_length=2, max_length=120)
    department: str = Field(..., min_length=2, max_length=120)
    urgency: UrgencyLevel = "P3"
    urgency_score: float = Field(default=1, ge=1.0, le=100.0, allow_inf_nan=False)
    daily_urgency_escalation: bool = False
    daily_urgency_increment: float = Field(default=0.0, ge=0.0, le=25.0, allow_inf_nan=False)
    escalation_reason: str | None = Field(default=None, max_length=300)
    sla_hours: int = Field(default=72, ge=1, le=720)
    confidence: float = Field(..., ge=0.0, le=1.0)
    jurisdiction_clear: bool = True
    ward_or_gp: str | None = None
    issue_summary: str = Field(..., min_length=5, max_length=500)
    rationale: str = Field(..., min_length=3, max_length=500)

    @model_validator(mode="before")
    @classmethod
    def require_evidence_or_legacy_triage(cls, data):
        if isinstance(data, dict) and not data.get("severity_signals") and not {"urgency","urgency_score","sla_hours"} <= data.keys():
            raise ValueError("Include grounded severity_signals for all four dimensions")
        return data

    @field_validator("severity_signals")
    @classmethod
    def validate_signals(cls, value):
        from jansahayak.rules.severity import RUBRIC, DEFAULTS
        if value and value.keys() != RUBRIC.keys():
            raise ValueError("Supply all four severity dimensions")
        for key, signal in value.items():
            labels = {label for label, _, _ in RUBRIC[key]} | {DEFAULTS[key][0]}
            if signal.get("value") not in labels or not isinstance(signal.get("quote"), str):
                raise ValueError(f"Invalid label or missing quote for {key}")
        return value

    @field_validator("service", "department")
    @classmethod
    def normalize_identifier(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be empty")
        return cleaned

    @model_validator(mode="after")
    def validate_daily_escalation(self) -> "TriageOutput":
        from jansahayak.rules.ontology import DEPARTMENT_ONTOLOGY
        if self.service not in DEPARTMENT_ONTOLOGY.get(self.department, {}):
            raise ValueError("Select a listed department and its corresponding service")
        if not self.daily_urgency_escalation and self.daily_urgency_increment != 0.0:
            raise ValueError("daily_urgency_increment must be 0 when daily_urgency_escalation is false")
        if self.daily_urgency_escalation and self.daily_urgency_increment <= 0.0:
            raise ValueError("daily_urgency_increment must be > 0 when daily_urgency_escalation is true")
        self.urgency_score = normalize_initial_urgency_score(self.urgency, self.urgency_score)
        self.daily_urgency_increment = min(self.daily_urgency_increment, MAX_DAILY_URGENCY_INCREMENT)
        return self


class GeoMatchResult(BaseModel):
    """Output from Node 4 (Geo-Semantic Radar Node)."""

    match_status: Literal["ACTIVE_MATCH", "CLOSED_RECURRENCE", "NO_MATCH"]
    matched_case_id: str | None = None
    similarity_score: float = Field(default=0.0, ge=0.0, le=1.0)
    distance_m: float | None = None
    used_gps: bool = False
    search_radius_m: float | None = None
    matched_case_status: str | None = None


class RoutingDecision(BaseModel):
    """Output from Node 6 (Deterministic Rules Engine)."""

    queue_name: str
    department: str
    service: str
    urgency: UrgencyLevel
    urgency_score: float = Field(default=45.0, ge=1.0, le=100.0)
    daily_urgency_escalation: bool = False
    daily_urgency_increment: float = Field(default=0.0, ge=0.0, le=25.0)
    escalation_reason: str | None = None
    sla_hours: int
    is_p0_emergency: bool = False
    escalation_level: int = Field(default=0, ge=0, le=3)
    policy_tags: list[str] = Field(default_factory=list)
    master_case_id: str


class DispatchReceipt(BaseModel):
    """Output from Node 7 (Dispatch & Analytics Action)."""

    dispatch_id: str
    ticket_id: str
    master_case_id: str
    queue_name: str
    is_p0_emergency: bool
    urgency: UrgencyLevel = "P2"
    urgency_score: float = Field(default=45.0, ge=1.0, le=100.0)
    daily_urgency_escalation: bool = False
    daily_urgency_increment: float = Field(default=0.0, ge=0.0, le=25.0)
    escalation_level: int
    citizen_message: str
    emergency_112_warning: bool = False
    unique_reporter_count: int = 1
    priority_score: float = 1.0
    dashboard_updated: bool = True
    metadata: dict[str, Any] = Field(default_factory=dict)


class IntakeIssueItem(BaseModel):
    """Single distinct civic grievance extracted during multi-turn conversational intake."""

    title: str = Field(..., min_length=2, max_length=120)
    description: str = Field(..., min_length=3, max_length=600)
    department_hint: str | None = Field(default=None, max_length=120)
    service_hint: str | None = Field(default=None, max_length=120)
    hazard_score: float = Field(default=0.0, ge=0.0, le=1.0)


class IntakeEvaluation(BaseModel):
    """Structured multi-turn conversational intake assessment."""

    intent: Literal[
        "greeting_or_chitchat",
        "question_only",
        "out_of_scope_redirect",
        "incomplete_complaint",
        "ready_to_register",
    ] = "incomplete_complaint"
    has_actionable_issue: bool = False
    redirect_category: Literal["rti_up","rti_central","police","emergency","crisis","bank","tax","central","clarity"] | None = None
    has_specific_location: bool = False
    user_confirmed_submit: bool = False
    noted_points: list[str] = Field(default_factory=list)
    synthesized_issue: str = ""
    issues: list[IntakeIssueItem] = Field(default_factory=list)
    missing_info: list[str] = Field(default_factory=list)
    assistant_reply_en: str = ""
    assistant_reply_hi: str = ""
    chat_title_en: str = ""
    chat_title_hi: str = ""
    needs_post_dispatch_followup: bool = False
    recommended_followup_prompt: str | None = None


class FollowupAuditDecision(BaseModel):
    """Structured output when agent checks if an existing case needs citizen info."""

    needs_followup: bool = False
    requested_items: list[str] = Field(default_factory=list)
    prompt_en: str = ""
    prompt_hi: str = ""
    rationale: str = ""
