"""Abstract adapter interfaces for Audio, Vision, Text, Triage LLM, and Embeddings."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from jansahayak.schemas.payload import AudioInput, VisionInput
from jansahayak.schemas.triage import AudioExtraction, TextExtraction, VisionExtraction


class AudioAdapter(Protocol):
    def process(self, audio: AudioInput, language_hint: str | None = None) -> AudioExtraction: ...


class VisionAdapter(Protocol):
    def process(self, items: list[VisionInput]) -> VisionExtraction: ...


class TextAdapter(Protocol):
    def process(self, text: str, language_hint: str | None = None) -> TextExtraction: ...


class TriageLLMAdapter(Protocol):
    def generate_triage_json(
        self,
        canonical: dict[str, Any],
        retry_error: str | None = None,
        attempt: int = 0,
    ) -> str: ...


class EmbeddingAdapter(Protocol):
    def embed(self, text: str) -> list[float]: ...


class IntakeChatAdapter(Protocol):
    """Conversational intake & follow-up demand adapter."""

    def evaluate_turn(
        self,
        conversation_history: list[dict[str, str]],
        noted_points: list[str],
        canonical: dict[str, Any],
        turn: int,
    ) -> dict[str, Any]: ...

    def craft_followup_demand(
        self,
        case_summary: str,
        raw_instruction: str,
        requested_items: list[str],
    ) -> dict[str, str]: ...

    def audit_case_completeness(
        self,
        case_summary: str,
        location_text: str,
        attachments_count: int,
        triage_output: dict[str, Any] | None,
        existing_followups: list[dict[str, Any]],
    ) -> dict[str, Any]: ...

    def craft_resolution_report(
        self,
        case_data: dict[str, Any],
        resolution_notes: str,
        operator_id: str,
    ) -> dict[str, str]: ...


@dataclass
class AdapterBundle:
    audio: AudioAdapter
    vision: VisionAdapter
    text: TextAdapter
    triage_llm: TriageLLMAdapter
    embeddings: EmbeddingAdapter
    intake_chat: IntakeChatAdapter | None = None
