"""Repository interface and shared ranking/escalation/aging helpers for Geo-Semantic Radar & Case Storage."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Protocol

from jansahayak.schemas.triage import GeoMatchResult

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
    """Monotonically escalate urgency based on unique citizen corroboration count."""
    if unique_reporter_count >= p0_threshold:
        target = "P0"
    elif unique_reporter_count >= p1_threshold:
        target = "P1"
    elif unique_reporter_count >= p2_threshold:
        target = "P2"
    else:
        target = "P3"
    return max_urgency(current_urgency, target)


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
) -> tuple[float, str, int, float]:
    """Compute effective 0-100 urgency score & tier accounting for unseen days while OPEN/REOPENED_L2."""
    current = min(100.0, max(1.0, round(float(stored_score), 2)))
    if (
        status not in ("OPEN", "REOPENED_L2")
        or not daily_escalation
        or daily_increment <= 0.0
        or aging_anchor_at is None
    ):
        return current, stored_urgency, 0, 0.0

    ref_now = now or datetime.now(timezone.utc)
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=timezone.utc)
    anchor = aging_anchor_at if aging_anchor_at.tzinfo else aging_anchor_at.replace(tzinfo=timezone.utc)

    elapsed_s = max(0.0, (ref_now - anchor).total_seconds())
    days_unseen = int(elapsed_s // 86400)
    if days_unseen <= 0:
        return current, stored_urgency, 0, 0.0

    added = round(days_unseen * float(daily_increment), 2)
    effective_score = min(100.0, round(current + added, 2))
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
    ) -> tuple[str, int, float, float]: ...

    def update_case_status(
        self,
        case_id: str,
        status: str,
        operator_id: str,
        notes: str | None = None,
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
    def list_cases(self, limit: int = 100, as_of: datetime | None = None) -> list[dict[str, Any]]: ...
    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_dm_audit_feed(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_audit_ledger(self, thread_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]: ...
    def list_triage_corrections(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def get_dashboard_stats(self) -> dict[str, Any]: ...
