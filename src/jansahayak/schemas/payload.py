"""Input, intermediate, and API payload schemas."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field, model_validator


class GeoLocation(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    accuracy_m: float | None = Field(default=None, ge=0.0)
    source: Literal["device_gps", "exif", "user_pin", "geocoded"] = "device_gps"


class AudioInput(BaseModel):
    file_path: str | None = None
    audio_b64: str | None = None
    mime_type: str = "audio/wav"
    duration_sec: float | None = Field(default=None, ge=0.0)

    @model_validator(mode="after")
    def require_audio_source(self) -> "AudioInput":
        if not self.file_path and not self.audio_b64:
            raise ValueError("AudioInput requires either file_path or audio_b64")
        return self


class VisionInput(BaseModel):
    file_path: str | None = None
    image_b64: str | None = None
    media_type: Literal["photo", "video"] = "photo"

    @model_validator(mode="after")
    def require_media_source(self) -> "VisionInput":
        if not self.file_path and not self.image_b64:
            raise ValueError("VisionInput requires either file_path or image_b64")
        return self


class RawPayload(BaseModel):
    """Initial citizen submission entering Node 1 (Privacy & Modality Router)."""

    citizen_id: str = Field(..., min_length=1, description="Phone number, Aadhaar token, or portal user ID; hashed immediately.")
    channel: Literal["user_portal", "whatsapp", "voice_ivr", "web", "mobile"] = "user_portal"
    text: str | None = None
    audio: AudioInput | None = None
    vision: list[VisionInput] = Field(default_factory=list)
    location: GeoLocation | None = None
    ward_or_gp: str | None = None
    landmark: str | None = None
    language_hint: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class DeltaPayload(BaseModel):
    """Turn 2 clarification reply from citizen; processed delta-only by Node 1."""

    text: str | None = None
    audio: AudioInput | None = None
    vision: list[VisionInput] = Field(default_factory=list)
    location: GeoLocation | None = None
    ward_or_gp: str | None = None
    landmark: str | None = None
    conflict_explanation: str | None = None


class IntakeRequest(BaseModel):
    thread_id: str | None = None
    payload: RawPayload


class ClarifyResumeRequest(BaseModel):
    reply: DeltaPayload


class ManualTriageResumeRequest(BaseModel):
    operator_id: str = Field(..., min_length=1)
    triage_json: dict[str, Any]
    notes: str | None = None


class OperatorHitlResumeRequest(BaseModel):
    operator_id: str = Field(..., min_length=1)
    action: Literal["confirm", "override"] = "confirm"
    department: str | None = None
    service: str | None = None
    urgency: Literal["P0", "P1", "P2", "P3"] | None = None
    sla_hours: int | None = Field(default=None, ge=1, le=720)
    ward_or_gp: str | None = None
    resolve_conflict: bool = True
    notes: str | None = None


class CaseStatusUpdateRequest(BaseModel):
    status: Literal["OPEN", "IN_PROGRESS", "CLOSED", "REOPENED_L2"]
    operator_id: str = "official"
    resolution_notes: str | None = None
