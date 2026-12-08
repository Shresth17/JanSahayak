"""Repository interface and shared ranking/escalation/aging helpers for Geo-Semantic Radar & Case Storage."""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal, Protocol

from jansahayak.schemas.triage import GeoMatchResult
from jansahayak.urgency import DEFAULT_DAILY_URGENCY_INCREMENT, MAX_DAILY_URGENCY_INCREMENT

CaseGroup = Literal["active", "resolved"]

URGENCY_RANK: dict[str, int] = {
    "P0": 4,
    "P1": 3,
    "P2": 2,
    "P3": 1,
}

URGENCY_BASE_PRIORITY: dict[str, float] = {
    "P0": 10.0,
    "P1": 5.0,
    "P2": 2.0,
    "P3": 1.0,
}

URGENCY_DEFAULT_SCORE: dict[str, float] = {
    "P0": 90.0,
    "P1": 70.0,
    "P2": 45.0,
    "P3": 20.0,
}

URGENCY_MIN_SCORE: dict[str, float] = {
    "P0": 85.0,
    "P1": 65.0,
    "P2": 35.0,
    "P3": 1.0,
}

URGENCY_SLA_CAP: dict[str, int] = {
    "P0": 2,
    "P1": 24,
    "P2": 72,
    "P3": 168,
}

# Small daily increment applied when no explicit deterioration escalation is set so older complaints
# never starve permanently beneath newly filed higher-priority issues.
DEFAULT_STARVATION_DAILY_INCREMENT: float = DEFAULT_DAILY_URGENCY_INCREMENT


def resolve_daily_increment(
    daily_escalation: bool,
    daily_increment: float,
    default_increment: float = DEFAULT_STARVATION_DAILY_INCREMENT,
) -> float:
    """Return explicit deterioration increment or the baseline anti-starvation daily increment."""
    if daily_escalation and math.isfinite(float(daily_increment)) and float(daily_increment) > 0.0:
        return round(min(float(daily_increment), MAX_DAILY_URGENCY_INCREMENT), 2)
    if not math.isfinite(float(default_increment)):
        return DEFAULT_STARVATION_DAILY_INCREMENT
    return round(min(MAX_DAILY_URGENCY_INCREMENT, max(0.0, float(default_increment))), 2)


@dataclass(frozen=True)
class FoldResult:
    unique_reporter_count: int
    priority_score: float
    urgency: str
    urgency_score: float
    sla_hours: int
    is_new_citizen: bool
    urgency_escalated: bool
    escalation_level: int = 0
    daily_urgency_escalation: bool = False
    daily_urgency_increment: float = 0.0
    escalation_reason: str | None = None


def score_to_urgency_tier(score: float) -> str:
    if score >= 85.0:
        return "P0"
    if score >= 65.0:
        return "P1"
    if score >= 35.0:
        return "P2"
    return "P3"


def max_urgency(u1: str, u2: str | None) -> str:
    if not u2 or u2 not in URGENCY_RANK:
        return u1 if u1 in URGENCY_RANK else "P2"
    if u1 not in URGENCY_RANK:
        return u2
    return u1 if URGENCY_RANK[u1] >= URGENCY_RANK[u2] else u2


def compute_escalated_urgency(
    current_urgency: str,
    unique_reporter_count: int,
    p2_threshold: int = 2,
    p1_threshold: int = 3,
    p0_threshold: int = 5,
) -> str:
    """Corroboration affects queue position, never the intrinsic risk tier."""
    return current_urgency


def compute_priority_score(
    base_priority: float,
    unique_reporter_count: int,
    alpha: float = 1.5,
    cap: float = 5.0,
) -> float:
    """Apply capped logarithmic priority boost for unique corroborated citizens."""
    extra = max(0, unique_reporter_count - 1)
    boost = min(cap, alpha * math.log1p(extra))
    return round(base_priority + boost, 4)


def compute_effective_aging(
    stored_score: float,
    stored_urgency: str,
    status: str,
    daily_escalation: bool,
    daily_increment: float,
    aging_anchor_at: datetime | None,
    now: datetime | None = None,
    default_increment: float = DEFAULT_STARVATION_DAILY_INCREMENT,
) -> tuple[float, str, int, float]:
    """Compute effective 0-100 urgency score & tier accounting for unseen days while OPEN/REOPENED_L2.

    Complaints with explicit deterioration escalation use their higher daily_increment, while
    non-escalating complaints fall back to a small default anti-starvation increment so older
    complaints continue climbing in queue rank until reviewed.
    """
    current = min(100.0, max(1.0, round(float(stored_score), 2)))
    effective_increment = resolve_daily_increment(
        daily_escalation=daily_escalation,
        daily_increment=daily_increment,
        default_increment=default_increment,
    )
    if status not in ("OPEN", "REOPENED_L2", "ESCALATED_DM") or effective_increment <= 0.0 or aging_anchor_at is None:
        return current, stored_urgency, 0, 0.0

    ref_now = now or datetime.now(timezone.utc)
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    anchor = aging_anchor_at if aging_anchor_at.tzinfo else aging_anchor_at.replace(tzinfo=timezone.utc)

    elapsed_s = max(0.0, (ref_now - anchor).total_seconds())
    days_unseen = int(elapsed_s // 86400)
    if days_unseen <= 0:
        return current, stored_urgency, 0, 0.0

    added = min(15, round(days_unseen * effective_increment, 2))
    effective_score = min(100.0 if stored_urgency == "P0" else max(84.99, current), round(current + added, 2))
    effective_urgency = max_urgency(stored_urgency, score_to_urgency_tier(effective_score))
    return effective_score, effective_urgency, days_unseen, round(effective_score - current, 2)


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    import numpy as np

    va = np.asarray(a, dtype=np.float32)
    vb = np.asarray(b, dtype=np.float32)
    na = float(np.linalg.norm(va))
    nb = float(np.linalg.norm(vb))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return float(np.dot(va, vb) / (na * nb))


_TIER_STEP_UP = {
    "P3": "P2",
    "P2": "P1",
    "P1": "P0",
    "P0": "P0",
}


def bump_urgency_tier_and_score(
    current_score: float,
    current_urgency: str,
    min_tier: str = "P1",
    min_boost: float = 15.0,
) -> tuple[float, str]:
    """Raise urgency score & step up tier monotonically on citizen reopen / escalation."""
    normalized_tier = current_urgency if current_urgency in URGENCY_RANK else "P2"
    stepped_tier = _TIER_STEP_UP.get(normalized_tier, "P1")
    target_tier = max_urgency(stepped_tier, min_tier)
    boosted_score = min(100.0, round(float(current_score) + float(min_boost), 2))
    tier_floor = max(
        URGENCY_MIN_SCORE.get(target_tier, 65.0),
        URGENCY_DEFAULT_SCORE.get(target_tier, 75.0),
    )
    final_score = min(100.0, max(boosted_score, tier_floor))
    final_urgency = max_urgency(target_tier, score_to_urgency_tier(final_score))
    return final_score, final_urgency


def apply_closure_verification_reset(
    meta: dict[str, Any],
    now_iso: str,
    operator_id: str | None = None,
    actor_role: str = "DEPARTMENT_OFFICER",
) -> dict[str, Any]:
    """Reset citizen_verification state for a new resolution round when marking CLOSED."""
    prev_cv = dict(meta.get("citizen_verification") or {})
    prev_report = dict(meta.get("resolution_report") or {})
    next_round = max(int(prev_cv.get("round") or 0), int(prev_report.get("round") or 0)) + 1
    reopen_count = int(prev_cv.get("reopen_count") or 0)
    is_dm = actor_role.upper() == "DM"

    meta["last_resolved_by"] = operator_id
    meta["last_resolved_role"] = "DM" if is_dm else "DEPARTMENT_OFFICER"
    meta["escalated_to_dm"] = False

    if is_dm:
        meta["dm_closed"] = True
        meta["reopen_locked"] = True
        meta["closed_by_dm_id"] = operator_id
        meta["citizen_verification"] = {
            "status": "DM_FINAL_CLOSED",
            "round": next_round,
            "updated_at": now_iso,
            "reopen_count": reopen_count,
            "can_reopen": False,
            "closed_by_role": "DM",
            "closed_by_operator_id": operator_id,
            "history": list(prev_cv.get("history") or []),
        }
    else:
        meta["dm_closed"] = False
        meta["reopen_locked"] = False
        meta["assigned_official_id"] = operator_id
        meta["citizen_verification"] = {
            "status": "PENDING",
            "round": next_round,
            "updated_at": now_iso,
            "reopen_count": reopen_count,
            "can_reopen": True,
            "resolved_by_operator_id": operator_id,
            "history": list(prev_cv.get("history") or []),
        }
    return meta


def apply_resolution_feedback(
    meta: dict[str, Any],
    current_escalation: int,
    current_queue: str | None,
    decision: str,
    comment: str | None,
    citizen_hash: str | None,
    now_iso: str,
) -> tuple[dict[str, Any], str, int, str, str, bool]:
    """Apply citizen post-resolution feedback (SATISFIED / REOPEN / NEEDS_TIME).

    First citizen rejection returns the case with raised urgency back to the resolving
    department official. Second+ citizen rejection after re-closure escalates directly
    to the District Magistrate (DM). DM-closed cases are permanently locked.
    """
    if decision == "REOPEN" and (meta.get("dm_closed") or meta.get("reopen_locked")):
        raise PermissionError(
            "This complaint was closed by the District Magistrate (DM) and cannot be reopened."
        )

    clean_comment = (comment or "").strip() or None
    prev_cv = dict(meta.get("citizen_verification") or {})
    prev_report = dict(meta.get("resolution_report") or {})
    round_num = max(1, int(prev_cv.get("round") or prev_report.get("round") or 1))
    history = list(prev_cv.get("history") or [])
    entry: dict[str, Any] = {
        "decision": decision,
        "round": round_num,
        "at": now_iso,
    }
    if clean_comment:
        entry["comment"] = clean_comment
    if citizen_hash:
        entry["citizen_hash"] = citizen_hash
    history.append(entry)

    reopen_count = int(prev_cv.get("reopen_count") or 0)
    prev_resolver = prev_cv.get("resolved_by_operator_id") or meta.get("last_resolved_by")
    escalated_to_dm = bool(meta.get("escalated_to_dm"))

    if decision == "SATISFIED":
        v_status = "SATISFIED"
        next_status = "CLOSED"
        next_esc = current_escalation
        can_reopen = False
        routed_to = prev_resolver
        audit_action = "CITIZEN_VERIFICATION_SATISFIED"
    elif decision == "NEEDS_TIME":
        v_status = "VERIFYING"
        next_status = "CLOSED"
        next_esc = current_escalation
        can_reopen = not bool(meta.get("reopen_locked"))
        routed_to = prev_resolver
        audit_action = "CITIZEN_VERIFICATION_DEFERRED"
    else:
        reopen_count += 1
        can_reopen = False
        if reopen_count == 1:
            # First negative review: reopen with raised urgency back to the official who closed it
            v_status = "REOPENED"
            next_status = "REOPENED_L2"
            next_esc = max(current_escalation, 2)
            escalated_to_dm = False
            routed_to = prev_resolver or "department-desk"
            meta["escalated_to_dm"] = False
            meta["assigned_official_id"] = routed_to
            audit_action = "CITIZEN_REOPENED_TO_RESOLVER"
        else:
            # Second+ negative review after re-closure: escalate to District Magistrate (DM)
            v_status = "ESCALATED_DM"
            next_status = "ESCALATED_DM"
            next_esc = max(current_escalation, 3)
            escalated_to_dm = True
            routed_to = "DM_DESK"
            if current_queue and current_queue != "DM_ESCALATION_DESK":
                meta["original_queue"] = current_queue
            meta["escalated_to_dm"] = True
            meta["assigned_official_id"] = "DM-LKO-01"
            meta["dm_escalation_reason"] = (
                f"Citizen gave negative feedback #{reopen_count} after resolution by {prev_resolver or 'department official'}."
            )
            audit_action = "CITIZEN_ESCALATED_TO_DM"

    verification: dict[str, Any] = {
        "status": v_status,
        "round": round_num,
        "updated_at": now_iso,
        "reopen_count": reopen_count,
        "can_reopen": can_reopen,
        "escalated_to_dm": escalated_to_dm,
        "resolved_by_operator_id": prev_resolver,
        "routed_to_operator": routed_to,
        "history": history,
    }
    if clean_comment:
        verification["comment"] = clean_comment
        if decision == "REOPEN":
            verification["reopen_reason"] = clean_comment
    meta["citizen_verification"] = verification
    return meta, next_status, next_esc, v_status, audit_action, escalated_to_dm


class PendingCaseReportsError(Exception):
    """A master case cannot be closed while linked submissions await review."""


class MasterAlreadyClosedError(Exception):
    """An active radar match closed before the submission was saved."""


OPEN_REPORT_FILTER = "kind <> 'original' AND closed_at IS NULL"
CASE_WITH_OPEN_REPORTS = f"""
    SELECT master_cases.*, (
        SELECT COUNT(*) FROM case_reports WHERE case_id = master_cases.case_id AND {OPEN_REPORT_FILTER}
    ) AS open_report_count FROM master_cases
"""


def require_case_officer(old_status: str, meta: dict[str, Any], actor_role: str) -> None:
    role_upper = actor_role.upper()
    is_dm = role_upper == "DM"
    is_dm_locked_case = (
        old_status == "ESCALATED_DM"
        or bool(meta.get("escalated_to_dm"))
        or bool(meta.get("dm_closed"))
        or bool(meta.get("reopen_locked"))
    )
    if is_dm_locked_case and not is_dm:
        raise PermissionError(
            "This complaint is escalated to or closed by the District Magistrate (DM); department officials cannot modify it."
        )


def prepare_case_status_update(
    *,
    case_id: str,
    department: str,
    old_status: str,
    requested_status: str,
    current_escalation: int,
    current_queue: str | None,
    meta: dict[str, Any],
    operator_id: str,
    actor_role: str,
    notes: str | None,
    now_iso: str,
) -> tuple[str, int, str | None, dict[str, Any], tuple[str, str, str, dict[str, Any]] | None]:
    """Validate DM/department permissions and prepare updated status & metadata."""
    require_case_officer(old_status, meta, actor_role)
    is_dm = actor_role.upper() == "DM"

    cleaned_note = (notes or "").strip()
    if cleaned_note:
        officer_notes = list(meta.get("officer_notes") or [])
        officer_notes.append(
            {
                "note_id": f"NOTE-{uuid.uuid4().hex[:8].upper()}",
                "operator_id": operator_id,
                "role": "DM" if is_dm else "DEPARTMENT_OFFICER",
                "note": cleaned_note,
                "status": requested_status,
                "created_at": now_iso,
            }
        )
        meta["officer_notes"] = officer_notes

    effective_status = requested_status
    next_esc = int(current_escalation)
    next_queue = current_queue
    dm_event: tuple[str, str, str, dict[str, Any]] | None = None

    if requested_status == "CLOSED":
        if cleaned_note:
            meta["resolution_notes"] = cleaned_note
        meta = apply_closure_verification_reset(
            meta,
            now_iso,
            operator_id=operator_id,
            actor_role=actor_role,
        )
        if is_dm:
            dm_event = (
                "DM_FINAL_CLOSURE",
                "HIGH",
                f"DM ({operator_id}) resolved & permanently closed case {case_id}.",
                {"operator_id": operator_id, "notes": cleaned_note, "reopen_locked": True},
            )
    elif requested_status == "IN_PROGRESS":
        if old_status == "ESCALATED_DM" and is_dm:
            # Keep status as ESCALATED_DM on DM's desk while marking active DM review
            effective_status = "ESCALATED_DM"
            meta["escalated_to_dm"] = True
            meta["dm_review_status"] = "UNDER_REVIEW"
            meta["assigned_official_id"] = operator_id
    elif requested_status == "REOPENED_L2":
        if is_dm:
            next_esc = max(next_esc, 3)
            meta["escalated_to_dm"] = False
            meta["dm_closed"] = False
            meta["reopen_locked"] = False
            meta["dm_remanded"] = True
            directive = (
                cleaned_note
                or f"District Magistrate directed {department} desk to re-inspect and resolve urgently."
            )
            meta["dm_directive"] = directive
            orig_q = meta.get("original_queue")
            if isinstance(orig_q, str) and orig_q and orig_q != "DM_ESCALATION_DESK":
                next_queue = orig_q
            dm_event = (
                "DM_REMANDED_TO_DEPARTMENT",
                "HIGH",
                f"DM ({operator_id}) sent case {case_id} back to {department} with directive.",
                {"operator_id": operator_id, "directive": directive},
            )
        else:
            next_esc = max(next_esc, 2)

    return effective_status, next_esc, next_queue, meta, dm_event


class CaseRepository(Protocol):
    def find_or_create_p0(
        self,
        citizen_hash: str,
        hazard_category: str,
        desk_queue: str,
        lat: float,
        lon: float,
        radius_m: float,
        window_hours: int,
    ) -> tuple[str, bool, int]: ...

    def search_geo_semantic(
        self,
        embedding: list[float],
        department: str,
        service: str,
        lat: float | None,
        lon: float | None,
        ward_or_gp: str | None,
        radius_m: float,
        window_days: int,
        active_gps_threshold: float,
        active_no_gps_threshold: float,
        closed_threshold: float,
    ) -> GeoMatchResult: ...

    def fold_to_master_case(
        self,
        case_id: str,
        citizen_hash: str,
        alpha: float,
        cap: float,
        incoming_urgency: str | None = None,
        incoming_urgency_score: float | None = None,
        p2_threshold: int = 2,
        p1_threshold: int = 3,
        p0_threshold: int = 5,
        report_id: str | None = None,
        report_summary: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> FoldResult: ...

    def reopen_fake_closure(
        self,
        case_id: str,
        citizen_hash: str,
        reason: str,
        alpha: float,
        cap: float,
        incoming_urgency: str | None = None,
        incoming_urgency_score: float | None = None,
        p2_threshold: int = 2,
        p1_threshold: int = 3,
        p0_threshold: int = 5,
        report_id: str | None = None,
        report_summary: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> FoldResult: ...

    def create_master_case(
        self,
        citizen_hash: str,
        department: str,
        service: str,
        issue_summary: str,
        urgency: str,
        sla_hours: int,
        ward_or_gp: str | None,
        lat: float | None,
        lon: float | None,
        embedding: list[float],
        urgency_score: float | None = None,
        daily_urgency_escalation: bool = False,
        daily_urgency_increment: float = 0.0,
        escalation_reason: str | None = None,
        metadata: dict[str, Any] | None = None,
        report_id: str | None = None,
        report_details: dict[str, Any] | None = None,
    ) -> tuple[str, int, float, float]: ...

    def case_dispatch_threads(self, case_id: str) -> list[str]: ...

    def list_case_reports(self, case_id: str) -> list[dict[str, Any]] | None: ...

    def save_recovered_report(self, case_id: str, report_id: str, summary: str, details: dict[str, Any]) -> None: ...

    def close_case_report(self, case_id: str, report_id: str, operator_id: str, actor_role: str, resolution_notes: str | None = None) -> bool: ...

    def update_report_review(self, case_id: str, report_id: str, operator_id: str, actor_role: str,
                             *, close: bool = False, notes: str | None = None) -> bool: ...

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
        actor_role: str = "DEPARTMENT_OFFICER",
    ) -> dict[str, Any] | None: ...

    def assign_case_queue(self, case_id: str, queue_name: str, sla_hours: int, escalation_level: int) -> None: ...

    def log_triage_correction(
        self,
        thread_id: str,
        stage: str,
        original_json: dict[str, Any] | None,
        corrected_json: dict[str, Any],
        notes: str | None = None,
    ) -> str: ...

    def append_audit_ledger(
        self,
        thread_id: str,
        case_id: str | None,
        node_name: str,
        action: str,
        details: dict[str, Any] | None = None,
    ) -> str: ...

    def save_dispatch_event(
        self,
        dispatch_id: str,
        thread_id: str,
        case_id: str,
        queue_name: str,
        is_p0: bool,
        receipt: dict[str, Any],
        report_id: str | None = None,
    ) -> None: ...

    def upsert_thread(
        self,
        thread_id: str,
        status: str,
        interrupt_type: str | None = None,
        master_case_id: str | None = None,
    ) -> None: ...

    def list_threads(
        self,
        interrupt_types: tuple[str, ...] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]: ...

    def get_case(self, case_id: str, as_of: datetime | None = None) -> dict[str, Any] | None: ...
    def list_case_page(
        self, *, page: int = 1, limit: int = 20, department: str | None = None,
        status: str | None = None, search: str | None = None, as_of: datetime | None = None,
        summary_only: bool = False, case_group: CaseGroup | None = None,
    ) -> dict[str, Any]: ...

    def list_cases(self, limit: int = 100, as_of: datetime | None = None) -> list[dict[str, Any]]: ...
    def list_p0_incidents(self, limit: int = 100, department: str | None = None) -> list[dict[str, Any]]: ...
    def list_dm_audit_feed(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_audit_ledger(self, thread_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]: ...
    def list_triage_corrections(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def get_dashboard_stats(self, department: str | None = None) -> dict[str, Any]: ...
    def create_followup_request(
        self,
        case_id: str,
        requested_by: str,
        operator_id: str,
        prompt: str,
        prompt_hi: str = "",
        requested_items: list[str] | None = None,
    ) -> dict[str, Any] | None: ...
    def list_case_followups(self, case_id: str) -> list[dict[str, Any]]: ...
    def fulfill_followup_request(
        self,
        case_id: str,
        citizen_text: str | None,
        attachments: list[dict[str, Any]] | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any] | None: ...
    def add_officer_note(
        self,
        case_id: str,
        operator_id: str,
        note: str,
        actor_role: str = "DEPARTMENT_OFFICER",
    ) -> dict[str, Any] | None: ...
    def save_resolution_report(
        self,
        case_id: str,
        operator_id: str,
        resolution_notes: str,
        report_en: str,
        report_hi: str,
    ) -> dict[str, Any] | None: ...
    def record_citizen_resolution_feedback(
        self,
        case_id: str,
        decision: str,
        comment: str | None = None,
        citizen_hash: str | None = None,
    ) -> dict[str, Any] | None: ...
