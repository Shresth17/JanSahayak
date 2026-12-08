"""Node 2: Cross-Modal Fusion Node (incremental merge + conflict detection)."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from jansahayak.guardrails import clean_input, redirect, safe_reply, scope_category
from jansahayak.config import Settings
from jansahayak.media import haversine_meters
from jansahayak.rules.ontology import (
    detect_all_civic_signals,
    detect_civic_signal,
    extract_deterministic_issue_items,
    merge_llm_and_deterministic_issues,
)
from jansahayak.schemas.triage import CanonicalIntake, IntakeEvaluation, ModalityConflict
from jansahayak.state import AgentState

if TYPE_CHECKING:
    from jansahayak.adapters.base import AdapterBundle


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


def extract_location_notes(history: list[dict[str, Any]]) -> list[str]:
    """Collect follow-up citizen turns that supply location/timing context without new issue keywords."""
    notes: list[str] = []
    for msg in history[1:]:
        if not isinstance(msg, dict) or msg.get("role") != "citizen":
            continue
        txt = str(msg.get("text") or msg.get("content") or "").strip()
        if txt and not detect_all_civic_signals(txt):
            notes.append(txt)
    return notes


def format_issue_description(
    issue: dict[str, Any],
    ward_or_gp: Any,
    landmark: Any,
    vision_caption: Any = None,
    extra_notes: list[str] | None = None,
) -> str:
    """Format a focused standalone issue description while preserving shared location & media context."""
    desc = str(issue.get("description") or issue.get("title") or "").strip()
    extras: list[str] = []
    if ward_or_gp and str(ward_or_gp).lower() not in desc.lower():
        extras.append(f"Ward/Area: {ward_or_gp}")
    if landmark and str(landmark).lower() not in desc.lower():
        extras.append(f"Near: {landmark}")
    for note in extra_notes or []:
        if note.lower() not in desc.lower():
            extras.append(f"Location/Details: {note}")
    if vision_caption and str(vision_caption) not in desc:
        extras.append(f"Media: {vision_caption}")
    return f"{desc} | {' | '.join(extras)}" if extras else desc


def _prioritize_p0_issues(issues: list[dict[str, Any]], p0_threshold: float) -> list[dict[str, Any]]:
    """Place any P0 safety issue first so primary graph P0 fast-path handles it first."""
    if len(issues) <= 1:
        return issues
    p0 = [item for item in issues if float(item.get("hazard_score") or 0.0) >= p0_threshold]
    non_p0 = [item for item in issues if float(item.get("hazard_score") or 0.0) < p0_threshold]
    return p0 + non_p0


def make_cross_modal_fusion_node(settings: Settings, adapters: AdapterBundle | None = None):
    """Node 2: Incremental merge to Canonical JSON + multi-turn conversational assessment."""

    def cross_modal_fusion(state: AgentState) -> dict[str, Any]:
        prev_canonical = dict(state.get("canonical") or {})
        raw = state.get("raw_payload") or {}
        delta = state.get("delta_payload") or {}
        turn = int(state.get("turn") or 1)
        audio = state.get("audio_result") or {}
        vision = state.get("vision_result") or {}
        text = state.get("text_result") or {}

        flags = set(state.get("guardrail_flags") or [])
        count = (state.get("redactions") or 0) + int(audio.get("pii_redacted_count") or 0)
        for result, field in ((audio, "transcript"), (vision, "caption")):
            if result.get(field):
                result[field], flagged, redacted = clean_input(result[field])
                count += redacted
                if flagged:
                    flags.add("instruction_filtered")
        if vision and (not vision.get("is_civic_image", True) or not vision.get("is_safe_content", True)):
            flags.add("unusable_media")
        history: list[dict[str, str]] = list(state.get("conversation_history") or [])
        turn_chunks: list[str] = []
        if text.get("cleaned_text"):
            turn_chunks.append(str(text["cleaned_text"]))
        if audio.get("transcript"):
            turn_chunks.append(str(audio["transcript"]))
        if vision.get("caption"):
            turn_chunks.append(f"[Media: {vision['caption']}]")
        if delta.get("conflict_explanation"):
            turn_chunks.append(str(delta["conflict_explanation"]))
        if delta.get("location") or (turn == 1 and raw.get("location") and not turn_chunks):
            loc_obj = delta.get("location") or raw.get("location")
            if isinstance(loc_obj, dict) and "lat" in loc_obj and "lon" in loc_obj:
                turn_chunks.append(f"[Shared GPS pin: {float(loc_obj['lat']):.5f}, {float(loc_obj['lon']):.5f}]")
        if delta.get("ward_or_gp") and str(delta["ward_or_gp"]) not in turn_chunks:
            turn_chunks.append(f"Area: {delta['ward_or_gp']}")
        if delta.get("landmark") and str(delta["landmark"]) not in turn_chunks:
            turn_chunks.append(f"Landmark: {delta['landmark']}")
        if turn_chunks:
            history.append({"role": "citizen", "text": " | ".join(turn_chunks)})

        desc_parts: list[str] = []
        if prev_canonical.get("merged_description"):
            prev_desc = str(prev_canonical["merged_description"])
            # Do not carry forward bare greetings as core grievance text once subsequent turns arrive
            if not (turn > 1 and _GREETING_ONLY_RE.match(prev_desc.strip())):
                desc_parts.append(prev_desc)
        _dedup_append(desc_parts, text.get("cleaned_text"))
        _dedup_append(desc_parts, audio.get("transcript"))
        _dedup_append(desc_parts, vision.get("caption"))
        if delta.get("conflict_explanation"):
            _dedup_append(desc_parts, f"Citizen clarification: {delta['conflict_explanation']}")
        merged_description = " | ".join(desc_parts)

        category = scope_category(merged_description)
        if category:
            return {"redirect_card": redirect(category), "status": "REDIRECTED", "conversation_history": history,
                    "guardrail_flags": sorted(flags), "redactions": count, "hazard_score": 0}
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
        prior_hazard = float(prev_canonical.get("hazard_score") or 0)
        if turn > 1 and re.search(r"false alarm|no (?:fire|gas leak|live wire)|आग नहीं|गलत सूचना", " ".join(turn_chunks), re.I):
            prior_hazard = 0
        hazard_score = max(prior_hazard, vision_hazard, text_hazard, audio_hazard)

        if vision_hazard >= settings.hazard_p0_threshold > max(text_hazard, audio_hazard):
            flags.add("visual_hazard_needs_verification")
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
        is_trivial_greeting = not audio and not vision and bool(_GREETING_ONLY_RE.match(desc_clean))
        if len(desc_clean) < 8 or is_trivial_greeting:
            missing_slots.append("issue_description")

        primary_issue = vision_service or text_service or audio_service or prev_canonical.get("primary_issue_hint")
        noted_points: list[str] = list(state.get("noted_points") or [])
        has_actionable_issue = bool(desc_clean) and not is_trivial_greeting and "issue_description" not in missing_slots
        if not adapters or not adapters.intake_chat:
            has_actionable_issue = has_actionable_issue and bool(primary_issue or re.search(
                r"broken|repair|damage|pollution|smog|bench|community hall|street|road|water|electric|sanitation|drain|garbage|power|पानी|बिजली|सड़क|सड़क|सफाई|गड्ढ|नाली|खराब|कूड़ा|बत्ती",
                desc_clean, re.I))
            if not has_actionable_issue and "issue_description" not in missing_slots:
                missing_slots.append("issue_description")
        intake_eval_dict: dict[str, Any] | None = None
        pending_multi_issues: list[dict[str, Any]] = []

        if not is_trivial_greeting and desc_clean:
            det_items = extract_deterministic_issue_items(desc_clean)
            if len(det_items) >= 2:
                pending_multi_issues = _prioritize_p0_issues(det_items, settings.hazard_p0_threshold)

        focused_desc = merged_description
        focused_hint = primary_issue
        if len(pending_multi_issues) >= 2 and not missing_slots:
            focused_desc = format_issue_description(
                pending_multi_issues[0],
                ward_or_gp=ward_or_gp,
                landmark=landmark,
                vision_caption=vision.get("caption"),
                extra_notes=extract_location_notes(history),
            )
            focused_hint = str(pending_multi_issues[0].get("service_hint") or primary_issue or "")

        canonical = CanonicalIntake(
            merged_description=focused_desc,
            detected_languages=langs,
            primary_issue_hint=focused_hint,
            location=effective_location,
            exif_location=exif_location,
            ward_or_gp=ward_or_gp,
            landmark=landmark,
            hazard_score=round(hazard_score, 4),
            hazard_category=hazard_category,
            modality_conflicts=conflicts,
            missing_slots=missing_slots,
            has_valid_location=has_valid_location,
            noted_points=noted_points,
            has_actionable_issue=has_actionable_issue,
        )

        should_run_intake_chat = (
            adapters is not None
            and adapters.intake_chat is not None
            and not (hazard_score >= settings.hazard_p0_threshold and canonical.location is not None)
        )
        if should_run_intake_chat:
            assert adapters is not None and adapters.intake_chat is not None
            raw_eval = adapters.intake_chat.evaluate_turn(
                conversation_history=history,
                noted_points=noted_points,
                canonical=canonical.model_dump(),
                turn=turn,
            )
            eval_obj = IntakeEvaluation.model_validate(raw_eval)
            eval_obj.assistant_reply_en = safe_reply(eval_obj.assistant_reply_en, "Please describe what happened and where.")
            eval_obj.assistant_reply_hi = safe_reply(eval_obj.assistant_reply_hi, "कृपया बताएँ कि क्या हुआ और कहाँ हुआ।")
            if eval_obj.intent == "out_of_scope_redirect":
                return {"status": "REDIRECTED", "redirect_card": redirect(scope_category(desc_clean) or eval_obj.redirect_category or "clarity"),
                        "guardrail_flags": sorted(flags), "redactions": count}
            citizen_text = " ".join(
                str(msg.get("text") or msg.get("content") or "")
                for msg in history
                if msg.get("role") == "citizen"
            )
            has_actionable_issue = bool(eval_obj.has_actionable_issue)
            if has_actionable_issue:
                pending_multi_issues = _prioritize_p0_issues(
                    merge_llm_and_deterministic_issues(
                        [item.model_dump() for item in eval_obj.issues],
                        citizen_text=citizen_text,
                        synthesized_fallback=eval_obj.synthesized_issue,
                    ),
                    settings.hazard_p0_threshold,
                )
            else:
                pending_multi_issues = []

            intake_eval_dict = eval_obj.model_dump()
            intake_eval_dict["issues"] = pending_multi_issues
            noted_points = list(eval_obj.noted_points or noted_points)
            has_specific_loc = bool(eval_obj.has_specific_location) or has_valid_gps

            if has_actionable_issue and eval_obj.synthesized_issue.strip():
                synth = eval_obj.synthesized_issue.strip()
                if vision.get("caption") and str(vision["caption"]) not in synth:
                    merged_description = f"{synth} | Media: {vision['caption']}"
                elif merged_description and merged_description not in synth and len(merged_description) > len(synth):
                    merged_description = f"{synth} | {merged_description}"
                else:
                    merged_description = synth

            # Derive exact missing_slots for downstream clarification/UI chips
            missing_slots = []
            if not has_actionable_issue:
                missing_slots.append("issue_description")
            else:
                if not has_specific_loc and not (eval_obj.user_confirmed_submit and has_valid_location):
                    missing_slots.append("location_or_ward")
                if eval_obj.intent != "ready_to_register" and not eval_obj.user_confirmed_submit:
                    for item in eval_obj.missing_info:
                        cleaned_item = item.strip()
                        if cleaned_item and cleaned_item not in missing_slots:
                            missing_slots.append(cleaned_item)
                    if not missing_slots:
                        missing_slots.append("issue_details")

            will_register = has_actionable_issue and (
                (eval_obj.intent == "ready_to_register" and has_specific_loc)
                or (bool(eval_obj.user_confirmed_submit) and has_valid_location)
            )
            final_desc = merged_description
            final_hint = primary_issue or (eval_obj.synthesized_issue.strip()[:120] if has_actionable_issue else None)
            if will_register and len(pending_multi_issues) >= 2:
                final_desc = format_issue_description(
                    pending_multi_issues[0],
                    ward_or_gp=ward_or_gp,
                    landmark=landmark,
                    vision_caption=vision.get("caption"),
                    extra_notes=extract_location_notes(history),
                )
                final_hint = (
                    str(
                        pending_multi_issues[0].get("service_hint")
                        or pending_multi_issues[0].get("title")
                        or final_hint
                        or ""
                    )[:120]
                    or final_hint
                )

            canonical = CanonicalIntake(
                merged_description=final_desc,
                detected_languages=langs,
                primary_issue_hint=final_hint,
                location=effective_location,
                exif_location=exif_location,
                ward_or_gp=ward_or_gp,
                landmark=landmark,
                hazard_score=round(hazard_score, 4),
                hazard_category=hazard_category,
                modality_conflicts=conflicts,
                missing_slots=missing_slots,
                has_valid_location=has_valid_location,
                noted_points=noted_points,
                has_actionable_issue=has_actionable_issue,
            )

        if not canonical.has_actionable_issue and (state.get("clarify_retries") or 0) >= settings.max_intake_turns:
            return {"status": "REDIRECTED", "redirect_card": redirect("clarity"), "guardrail_flags": sorted(flags), "redactions": count}
        return {
            "guardrail_flags": sorted(flags), "redactions": count,
            "canonical": canonical.model_dump(),
            "modality_conflicts": [c.model_dump() for c in conflicts],
            "hazard_score": canonical.hazard_score,
            "hazard_category": canonical.hazard_category,
            "conversation_history": history,
            "noted_points": noted_points,
            "intake_evaluation": intake_eval_dict,
            "pending_multi_issues": pending_multi_issues,
            "delta_payload": None,
            "audit_log": [
                {
                    "node": "cross_modal_fusion",
                    "hazard_score": canonical.hazard_score,
                    "conflicts": len(conflicts),
                    "missing_slots": missing_slots,
                    "noted_points_count": len(noted_points),
                    "intake_intent": intake_eval_dict.get("intent") if intake_eval_dict else None,
                    "issue_count": len(pending_multi_issues),
                }
            ],
        }

    return cross_modal_fusion
