"""Officer queue order, database paging and filtering across page boundaries."""
from datetime import datetime, timedelta, timezone

from conftest import portal_client

from jansahayak.api.app import create_app


def test_full_queue_is_filtered_and_ranked_before_paging(build_test_service, monkeypatch):
    svc = build_test_service()
    repo = svc.repo
    now = datetime.now(timezone.utc)
    # Equal timestamps and scores make a stable final tie-breaker necessary.
    rows = []
    for i in range(550):
        dept = "Roads" if i < 505 else "Water"
        status = "OPEN" if i < 547 else "CLOSED"
        if i in (510, 515, 520):
            status = "IN_PROGRESS"
        score = 98 if status == "CLOSED" else 66 if dept == "Roads" else 40
        rows.append((f"JS-{i:03}", dept, f"Leak {i}", score, status, now.isoformat(), now.isoformat()))
    with repo._conn:
        repo._conn.executemany("""
            INSERT INTO master_cases (case_id, department, issue_summary, urgency_score, status,
                                      created_at, updated_at, service, urgency, sla_hours, embedding_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'water_pipe', 'P2', 24, '[]')
        """, rows)
        repo._conn.execute("UPDATE master_cases SET issue_summary = 'पानी 50%_कम' WHERE case_id = 'JS-549'")

    client = portal_client(svc)
    endpoint = "/api/v1/official/cases"
    def get_page(**params):
        response = client.get(endpoint, params={"department": "water", "summary_only": True, **params})
        assert response.status_code == 200
        return response.json()

    def unexpected_hydration(*args, **kwargs):
        raise AssertionError("A summary page should never fetch a full case or follow-up history")
    monkeypatch.setattr(repo, "_row_to_case", unexpected_hydration)
    pages = [get_page(page=n) for n in (1, 2, 3)]
    assert [len(p["cases"]) for p in pages] == [20, 20, 5]
    assert all((p["total"], p["total_pages"], p["page_size"], p["under_review_count"]) == (45, 3, 20, 3) for p in pages)
    cases = [case for p in pages for case in p["cases"]]
    assert [c["case_id"] for c in cases] == [f"JS-{i:03}" for i in range(505, 550)]
    assert [c["rank"] for c in cases] == list(range(1, 46))
    assert [c["status"] for c in cases[-3:]] == ["CLOSED"] * 3
    assert not any(c["status"] == "CLOSED" for c in cases[:-3])
    assert get_page(page=2)["cases"] == pages[1]["cases"]
    assert get_page(page=99) == pages[-1]

    match = get_page(status="closed", search="50%_")
    assert match["total"] == 1 and match["cases"][0]["case_id"] == "JS-549"
    assert get_page(search="पानी")["total"] == 1
    assert get_page(search="js-549")["total"] == 1
    assert get_page(department="Roads", search="पानी")["total"] == 0
    empty = get_page(search="no such case", page=3)
    assert (empty["page"], empty["total"], empty["cases"]) == (1, 0, [])
    for params in ({"page": 0}, {"limit": 0}):
        assert client.get(endpoint, params=params).status_code == 422

    # A reopened case returns to the active group with its existing urgency.
    with repo._conn:
        repo._conn.execute("UPDATE master_cases SET status = 'REOPENED_L2' WHERE case_id = 'JS-549'")
    assert get_page()["cases"][0]["case_id"] == "JS-549"


def test_page_order_and_displayed_scores_follow_simulated_aging(build_test_service):
    repo = build_test_service().repo
    anchor = datetime.now(timezone.utc)
    ids = []
    for i, (score, daily, status) in enumerate([(62, 3, "OPEN"), (64, 1, "IN_PROGRESS"), (80, 3, "CLOSED")]):
        case_id, *_ = repo.create_master_case(
            str(i), "Roads", "repair", "Broken road", "P2", 72, "Ward", None, None, [],
        )
        ids.append(case_id)
        with repo._conn:
            repo._conn.execute("""
                UPDATE master_cases SET urgency_score=?, daily_urgency_increment=?, daily_urgency_escalation=1,
                                        status=?, aging_anchor_at=? WHERE case_id=?
            """, (score, daily, status, anchor.isoformat(), case_id))
    for days, expected in [(0, [ids[1], ids[0], ids[2]]), (2, [ids[0], ids[1], ids[2]])]:
        as_of = anchor + timedelta(days=days, seconds=1)
        for page, case_id in enumerate(expected, 1):
            item = repo.list_case_page(page=page, limit=1, summary_only=True, as_of=as_of)["cases"][0]
            detail = repo.get_case(case_id, as_of=as_of)
            assert (item["case_id"], item["rank"]) == (case_id, page)
            assert (item["urgency_score"], item["urgency"]) == (detail["urgency_score"], detail["urgency"])


def test_officer_tabs_page_separately_and_follow_case_transitions(build_test_service):
    svc = build_test_service()
    repo = svc.repo
    client = portal_client(svc)
    endpoint = "/api/v1/official/cases"
    now = datetime.now(timezone.utc)
    ids = []
    for i in range(25):
        case_id, *_ = repo.create_master_case(
            str(i), "Water", "supply", f"Pump {i}", "P2", 24, "Ward 1", None, None, [],
        )
        ids.append(case_id)
        if i < 22:
            with repo._conn:
                repo._conn.execute(
                    "UPDATE master_cases SET status=?, closed_at=?, urgency_score=? WHERE case_id=?",
                    ("CLOSED" if i else "RESOLVED", (now - timedelta(days=i + 1)).isoformat() if i != 5 else None,
                     40 + i, case_id),
                )
    repo.create_master_case("other", "Roads", "repair", "Pump road", "P1", 24, "Ward 1", None, None, [])

    def page(group, **params):
        res = client.get(endpoint, params={"case_group": group, "department": "water", "summary_only": True, **params})
        assert res.status_code == 200
        return res.json()

    active = page("active")
    assert {c["case_id"] for c in active["cases"]} == set(ids[22:])
    assert (active["total"], active["active_total"], active["resolved_total"]) == (3, 3, 22)
    first, second = page("resolved"), page("resolved", page=2)
    assert (len(first["cases"]), len(second["cases"]), second["total_pages"]) == (20, 2, 2)
    assert [c["case_id"] for c in first["cases"] + second["cases"]] == ids[:5] + ids[6:22] + [ids[5]]
    assert second["cases"][-1]["closed_at"] is None
    assert page("resolved", search=ids[24])["total"] == 0
    assert page("active", search=ids[0])["resolved_total"] == 1
    assert page("active", status="IN_PROGRESS")["active_total"] == 3
    assert page("resolved", department="Roads")["total"] == 0

    case_id = ids[24]
    repo.update_case_status(case_id, status="CLOSED", operator_id="officer", notes="Water supply restored")
    assert page("resolved")["cases"][0]["case_id"] == case_id
    assert page("active", search=case_id)["total"] == 0
    repo.update_case_status(case_id, status="REOPENED_L2", operator_id="officer", notes="Repair needs review")
    assert page("active", status="REOPENED_L2")["cases"][0]["case_id"] == case_id
    assert page("resolved", search=case_id)["total"] == 0
