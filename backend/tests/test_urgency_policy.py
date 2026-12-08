from datetime import datetime, timedelta, timezone

import pytest

from jansahayak.rules.engine import evaluate_routing_rules
from jansahayak.schemas.triage import TriageOutput
from jansahayak.storage.base import compute_effective_aging, resolve_daily_increment


def triage(**changes):
    values = {
        "service": "pothole_repair",
        "department": "Public Works & Roads",
        "urgency": "P2",
        "urgency_score": 100,
        "daily_urgency_escalation": True,
        "daily_urgency_increment": 25,
        "sla_hours": 72,
        "confidence": 0.9,
        "issue_summary": "Pothole on the road",
        "rationale": "Road requires repair",
    }
    values.update(changes)
    return TriageOutput.model_validate(values)


@pytest.mark.parametrize(
    ("tier", "score", "expected"),
    [("P3", 100, 34.99), ("P2", 100, 64.99), ("P1", 100, 84.99),
     ("P0", 100, 95.0), ("P1", 20, 65.0), ("P2", 48, 48.0)],
)
def test_initial_score_stays_within_reported_tier(tier, score, expected):
    result = triage(urgency=tier, urgency_score=score)
    assert result.urgency_score == expected
    assert result.daily_urgency_increment == 3.0


def test_daily_limits_apply_to_old_and_new_values():
    assert resolve_daily_increment(False, 25) == 1.0
    assert resolve_daily_increment(True, 25) == 3.0
    assert resolve_daily_increment(True, 2) == 2.0
    now = datetime.now(timezone.utc)
    score, urgency, days, added = compute_effective_aging(
        45, "P2", "OPEN", True, 25, now - timedelta(days=2), now=now
    )
    assert (score, urgency, days, added) == (51.0, "P2", 2, 6.0)
    frozen = compute_effective_aging(45, "P2", "IN_PROGRESS", True, 25, now - timedelta(days=2), now=now)
    assert frozen == (45.0, "P2", 0, 0.0)


def test_emergency_still_takes_fast_path_with_bounded_score():
    result = evaluate_routing_rules({"is_p0_emergency": True, "hazard_score": 1.0})
    assert result.is_p0_emergency is True
    assert result.urgency == "P0"
    assert result.urgency_score == 95.0
    assert result.daily_urgency_increment == 3.0


def test_sqlite_new_case_applies_limits_even_if_called_directly(build_test_service):
    repo = build_test_service().repo
    case_id, _, _, score = repo.create_master_case(
        citizen_hash="scoring-test", department="Public Works & Roads", service="pothole_repair",
        issue_summary="Pothole on the road", urgency="P2", sla_hours=72, ward_or_gp="Ward 1",
        lat=None, lon=None, embedding=[0.0] * 384, urgency_score=100,
        daily_urgency_escalation=True, daily_urgency_increment=25,
    )
    case = repo.get_case(case_id)
    assert score == 64.99
    assert case["urgency"] == "P2"
    assert case["daily_urgency_increment"] == 3.0
