"""Shared bounds for initial triage scores and daily waiting-time increases."""

from __future__ import annotations

import math

# Initial scores stay within the agent's selected tier. Leave room for aging and
# corroboration; a newly reported case does not start at the absolute ceiling.
INITIAL_URGENCY_BOUNDS: dict[str, tuple[float, float]] = {
    "P3": (1.0, 34.99),
    "P2": (35.0, 64.99),
    "P1": (65.0, 84.99),
    "P0": (85.0, 95.0),
}
MAX_DAILY_URGENCY_INCREMENT = 3.0
DEFAULT_DAILY_URGENCY_INCREMENT = 1.0


def normalize_initial_urgency_score(urgency: str, score: float) -> float:
    """Keep a new case's score consistent with its selected urgency tier."""
    value = float(score)
    if not math.isfinite(value):
        raise ValueError("urgency score must be finite")
    lower, upper = INITIAL_URGENCY_BOUNDS.get(urgency, INITIAL_URGENCY_BOUNDS["P2"])
    return round(min(upper, max(lower, value)), 2)
