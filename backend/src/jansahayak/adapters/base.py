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


@dataclass
class AdapterBundle:
    audio: AudioAdapter
    vision: VisionAdapter
    text: TextAdapter
    triage_llm: TriageLLMAdapter
    embeddings: EmbeddingAdapter
