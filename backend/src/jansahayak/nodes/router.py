"""Node 1 (Privacy & Modality Router) and Parallel Modality Agents (Audio, Vision, Text)."""

from __future__ import annotations

from typing import Any

from langgraph.types import Send

from jansahayak.adapters.base import AdapterBundle
from jansahayak.config import Settings
from jansahayak.guardrails import clean_input
from jansahayak.privacy import compute_citizen_hash
from jansahayak.schemas.payload import AudioInput, VisionInput
from jansahayak.state import AgentState


def make_privacy_router_node(settings: Settings):
    """Node 1: Hash citizen_id with HMAC-SHA256, inspect payload (delta-only on Turn 2)."""

    def privacy_router(state: AgentState) -> dict[str, Any]:
        turn = int(state.get("turn") or 0) + 1
        raw = dict(state.get("raw_payload") or {})
        delta = state.get("delta_payload")

        citizen_hash = state.get("citizen_hash")
        if not citizen_hash:
            citizen_id = str(raw.get("citizen_id") or "anonymous")
            citizen_hash = compute_citizen_hash(citizen_id, settings.citizen_hmac_secret)
            # Redact raw citizen_id from persisted graph state after hashing
            raw["citizen_id"] = "[HASHED]"

        is_delta_turn = turn > 1 and delta is not None
        inspect_source = delta if is_delta_turn else raw

        flags = set(state.get("guardrail_flags") or [])
        count = state.get("redactions") or 0
        if is_delta_turn:
            count += int(inspect_source.pop("_masked", 0))
            if inspect_source.pop("_filtered", False):
                flags.add("instruction_filtered")
        for field in ("text", "ward_or_gp", "landmark", "conflict_explanation"):
            if inspect_source.get(field):
                value, flagged, n = clean_input(inspect_source[field])
                inspect_source[field] = value
                count += n
                if flagged:
                    flags.add("instruction_filtered")

        modalities: list[str] = []
        if inspect_source.get("audio"):
            modalities.append("audio")
        if inspect_source.get("vision"):
            modalities.append("vision")
        if inspect_source.get("text"):
            modalities.append("text")

        return {
            "turn": turn,
            "citizen_hash": citizen_hash,
            "channel": str(raw.get("channel") or "user_portal"),
            "raw_payload": raw,
            "delta_payload": delta,
            "guardrail_flags": sorted(flags),
            "redactions": count,
            "active_modalities": modalities,
            # Clear prior turn's modality extractions so subsequent turns process delta-only results cleanly.
            "audio_result": None,
            "vision_result": None,
            "text_result": None,
            "status": "PROCESSING",
            "audit_log": [
                {
                    "node": "privacy_router",
                    "turn": turn,
                    "delta_only": is_delta_turn,
                    "active_modalities": modalities,
                    "citizen_hash_prefix": citizen_hash[:12],
                }
            ],
        }

    return privacy_router


def route_modalities(state: AgentState) -> list[Send] | str:
    """Conditional fan-out to active modality agents in parallel, or direct to fusion."""
    modalities = state.get("active_modalities") or []
    sends: list[Send] = []
    if "audio" in modalities:
        sends.append(Send("audio_agent", state))
    if "vision" in modalities:
        sends.append(Send("vision_agent", state))
    if "text" in modalities:
        sends.append(Send("text_normalizer", state))
    if not sends:
        return "cross_modal_fusion"
    return sends


def make_audio_agent_node(adapters: AdapterBundle):
    """Parallel Audio Agent: Whisper transcription + intent & urgency detection."""

    def audio_agent(state: AgentState) -> dict[str, Any]:
        turn = int(state.get("turn") or 1)
        source = state.get("delta_payload") if (turn > 1 and state.get("delta_payload")) else state.get("raw_payload")
        audio_dict = (source or {}).get("audio")
        if not audio_dict:
            return {}
        lang_hint = (state.get("raw_payload") or {}).get("language_hint")
        extraction = adapters.audio.process(AudioInput.model_validate(audio_dict), language_hint=lang_hint)
        return {
            "audio_result": extraction.model_dump(),
            "audit_log": [{"node": "audio_agent", "turn": turn, "language": extraction.detected_language}],
        }

    return audio_agent


def make_vision_agent_node(adapters: AdapterBundle):
    """Parallel Vision Agent: Open-source VLM hazard score + EXIF GPS extraction."""

    def vision_agent(state: AgentState) -> dict[str, Any]:
        turn = int(state.get("turn") or 1)
        source = state.get("delta_payload") if (turn > 1 and state.get("delta_payload")) else state.get("raw_payload")
        vision_list = (source or {}).get("vision") or []
        if not vision_list:
            return {}
        items = [VisionInput.model_validate(v) for v in vision_list]
        extraction = adapters.vision.process(items)
        return {
            "vision_result": extraction.model_dump(),
            "audit_log": [
                {
                    "node": "vision_agent",
                    "turn": turn,
                    "hazard_score": extraction.hazard_score,
                    "has_exif": extraction.exif_location is not None,
                }
            ],
        }

    return vision_agent


def make_text_normalizer_node(adapters: AdapterBundle):
    """Parallel Text Normalizer: language detection + PII masking + noise cleanup."""

    def text_normalizer(state: AgentState) -> dict[str, Any]:
        turn = int(state.get("turn") or 1)
        source = state.get("delta_payload") if (turn > 1 and state.get("delta_payload")) else state.get("raw_payload")
        raw_text = (source or {}).get("text")
        if not raw_text:
            return {}
        lang_hint = (state.get("raw_payload") or {}).get("language_hint")
        extraction = adapters.text.process(str(raw_text), language_hint=lang_hint)
        return {
            "text_result": extraction.model_dump(),
            "audit_log": [
                {
                    "node": "text_normalizer",
                    "turn": turn,
                    "language": extraction.detected_language,
                    "pii_redacted": extraction.pii_redacted_count,
                }
            ],
        }

    return text_normalizer
