"""Node 2: Cross-Modal Fusion Node (incremental merge + conflict detection)."""

from __future__ import annotations

import re
from typing import Any

from jansahayak.config import Settings
from jansahayak.media import haversine_meters
from jansahayak.rules.ontology import detect_civic_signal
from jansahayak.schemas.triage import CanonicalIntake, ModalityConflict
from jansahayak.state import AgentState


_GREETING_ONLY_RE = re.compile(
    r"^(?:h+i+|h+e+l+o+|h+e+y+|namaste|namaskar|pranam|ok(?:ay)?|thanks?|thank\s+you|ji|sir|madam)"
    r"(?:[\s,!.]*(?:sir|madam|ji|bro|bhai|friend|there))*[\s,!.\?]*$",
    re.IGNORECASE,
)


def _dedup_append(parts: list[str], addition: str | None) -> None:
    if not addition:
        return
    cleaned = addition.strip()
    if cleaned and cleaned not in parts:
        parts.append(cleaned)


def make_cross_modal_fusion_node(settings: Settings):
    """Node 2: Incremental merge to Canonical JSON + emit modality_conflict flags."""

    def cross_modal_fusion(state: AgentState) -> dict[str, Any]:
        prev_canonical = dict(state.get("canonical") or {})
        raw = state.get("raw_payload") or {}
        delta = state.get("delta_payload") or {}
        audio = state.get("audio_result") or {}
        vision = state.get("vision_result") or {}
        text = state.get("text_result") or {}

        desc_parts: list[str] = []
        if prev_canonical.get("merged_description"):
            desc_parts.append(str(prev_canonical["merged_description"]))
        _dedup_append(desc_parts, text.get("cleaned_text"))
        _dedup_append(desc_parts, audio.get("transcript"))
        _dedup_append(desc_parts, vision.get("caption"))
        if delta.get("conflict_explanation"):
            _dedup_append(desc_parts, f"Citizen clarification: {delta['conflict_explanation']}")
        merged_description = " | ".join(desc_parts)

        langs: list[str] = list(prev_canonical.get("detected_languages") or [])
        for lang in (text.get("detected_language"), audio.get("detected_language")):
            if lang and lang != "unknown" and lang not in langs:
                langs.append(lang)

        claimed_location = delta.get("location") or prev_canonical.get("location") or raw.get("location")
        exif_location = vision.get("exif_location") or prev_canonical.get("exif_location")
        effective_location = claimed_location or exif_location

        ward_or_gp = delta.get("ward_or_gp") or prev_canonical.get("ward_or_gp") or raw.get("ward_or_gp")
        landmark = delta.get("landmark") or prev_canonical.get("landmark") or raw.get("landmark")

        # Evaluate hazard score from Vision VLM + Text/Audio emergency signals
        text_rule = detect_civic_signal(text.get("cleaned_text") or "")
        audio_rule = detect_civic_signal(audio.get("transcript") or "")
        vision_hazard = float(vision.get("hazard_score") or 0.0)
        text_hazard = float(text_rule["hazard_score"]) if text_rule else 0.0
        audio_hazard = float(audio_rule["hazard_score"]) if audio_rule else 0.0
        hazard_score = max(float(prev_canonical.get("hazard_score") or 0.0), vision_hazard, text_hazard, audio_hazard)

        hazard_category = (
            vision.get("hazard_category")
            or (text_rule["hazard_category"] if text_rule and text_rule["hazard_category"] else None)
            or (audio_rule["hazard_category"] if audio_rule and audio_rule["hazard_category"] else None)
            or prev_canonical.get("hazard_category")
        )

        # Detect cross-modal conflicts (Issue mismatch + EXIF/Claimed location mismatch)
        conflicts: list[ModalityConflict] = []
        text_service = text_rule["service"] if text_rule else None
        audio_service = audio_rule["service"] if audio_rule else None
        vision_service = vision.get("detected_issue")

        distinct_issues = {s for s in (text_service, audio_service, vision_service) if s}
        if len(distinct_issues) > 1:
            conflicts.append(
                ModalityConflict(
                    conflict_type="issue_mismatch",
                    description=f"Modalities indicate differing issues: {sorted(distinct_issues)}",
                    severity="high",
                    resolved=bool(delta.get("conflict_explanation")),
                )
            )

        if claimed_location and exif_location:
            dist = haversine_meters(
                float(claimed_location["lat"]),
                float(claimed_location["lon"]),
                float(exif_location["lat"]),
                float(exif_location["lon"]),
            )
            if dist > settings.exif_location_mismatch_m:
                conflicts.append(
                    ModalityConflict(
                        conflict_type="location_exif_mismatch",
                        description=f"Photo EXIF GPS is {dist:.0f}m away from reported pin/GPS.",
                        severity="medium",
                        resolved=bool(delta.get("conflict_explanation") or delta.get("location")),
                    )
                )

        # Completeness slots check
        missing_slots: list[str] = []
        has_valid_gps = effective_location is not None
        has_valid_location = has_valid_gps or bool(ward_or_gp)
        if not has_valid_location:
            missing_slots.append("location_or_ward")
        desc_clean = merged_description.strip()
        if len(desc_clean) < 8 or (not audio and not vision and bool(_GREETING_ONLY_RE.match(desc_clean))):
            missing_slots.append("issue_description")

        primary_issue = vision_service or text_service or audio_service or prev_canonical.get("primary_issue_hint")

        canonical = CanonicalIntake(
            merged_description=merged_description,
            detected_languages=langs,
            primary_issue_hint=primary_issue,
            location=effective_location,
            exif_location=exif_location,
            ward_or_gp=ward_or_gp,
            landmark=landmark,
            hazard_score=round(hazard_score, 4),
            hazard_category=hazard_category,
            modality_conflicts=conflicts,
            missing_slots=missing_slots,
            has_valid_location=has_valid_location,
        )

        return {
            "canonical": canonical.model_dump(),
            "modality_conflicts": [c.model_dump() for c in conflicts],
            "hazard_score": canonical.hazard_score,
            "hazard_category": canonical.hazard_category,
            "delta_payload": None,
            "audit_log": [
                {
                    "node": "cross_modal_fusion",
                    "hazard_score": canonical.hazard_score,
                    "conflicts": len(conflicts),
                    "missing_slots": missing_slots,
                }
            ],
        }

    return cross_modal_fusion
