"""Repository interface and shared math helpers for Geo-Semantic Radar & Case Storage."""

from __future__ import annotations

import math
from typing import Any, Protocol

import numpy as np

from jansahayak.schemas.triage import GeoMatchResult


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


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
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
    ) -> tuple[int, float]: ...

    def reopen_fake_closure(
        self,
        case_id: str,
        citizen_hash: str,
        reason: str,
        alpha: float,
        cap: float,
    ) -> tuple[int, float, int]: ...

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
        metadata: dict[str, Any] | None = None,
    ) -> tuple[str, int, float]: ...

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

    def get_case(self, case_id: str) -> dict[str, Any] | None: ...
    def list_cases(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_p0_incidents(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_dm_audit_feed(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def list_audit_ledger(self, thread_id: str | None = None, limit: int = 200) -> list[dict[str, Any]]: ...
    def list_triage_corrections(self, limit: int = 100) -> list[dict[str, Any]]: ...
    def get_dashboard_stats(self) -> dict[str, Any]: ...
