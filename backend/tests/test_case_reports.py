"""Per-submission summaries behind a merged master case."""

from conftest import portal_client
from jansahayak.privacy import compute_citizen_hash

from jansahayak.api.app import create_app
from jansahayak.storage.sqlite_store import SQLiteCaseRepository


def test_report_history_survives_restart_and_keeps_unique_reporter_count(build_test_service, tmp_path):
    db_file = str(tmp_path / "reports.db")
    service = build_test_service(db_file=db_file)
    repo = service.repo
    case_id, _, _, _ = repo.create_master_case(
        citizen_hash="first", department="Public Works & Roads", service="pothole_repair",
        issue_summary="Pothole on the main road", urgency="P2", sla_hours=72,
        ward_or_gp="Ward 1", lat=None, lon=None, embedding=[0.0] * 384, report_id="original-1",
    )
    repo.fold_to_master_case(case_id, "second", 1.5, 5, report_id="report-2", report_summary="Broken road outside school, call 9876543210")
    repo.fold_to_master_case(case_id, "second", 1.5, 5, report_id="report-2", report_summary="Broken road outside school, call 9876543210")
    repo.fold_to_master_case(case_id, "second", 1.5, 5, report_id="report-3", report_summary="Another road detail")
    repo.fold_to_master_case(case_id, "third", 1.5, 5, report_id="report-4", report_summary="Road flooded near market")

    assert repo.get_case(case_id)["unique_reporter_count"] == 3
    restarted = SQLiteCaseRepository(db_file)
    reports = restarted.list_case_reports(case_id)
    assert [r["kind"] for r in reports].count("original") == 1
    assert len(reports) == 4
    assert any("[PHONE_REDACTED]" in r["summary"] for r in reports)
    assert all("9876543210" not in r["summary"] for r in reports)
    assert restarted.list_case_reports("missing") is None
    response = portal_client(service).get(f"/api/v1/official/cases/{case_id}/reports")
    assert response.status_code == 200
    assert len(response.json()["reports"]) == 4


def test_existing_case_without_history_shows_only_known_original(build_test_service):
    repo = build_test_service().repo
    case_id, _, _, _ = repo.create_master_case(
        citizen_hash="first", department="Public Works & Roads", service="pothole_repair",
        issue_summary="Old report", urgency="P2", sla_hours=72,
        ward_or_gp="Ward 1", lat=None, lon=None, embedding=[0.0] * 384,
    )
    with repo._lock, repo._conn:
        repo._conn.execute("DELETE FROM case_reports WHERE case_id = ?", (case_id,))
    assert repo.list_case_reports(case_id)[0]["summary"] == "Old report"


def test_individual_reviews_gate_all_closure_paths(build_test_service, tmp_path):
    db_file = str(tmp_path / "linked.db")
    svc = build_test_service(db_file=db_file)
    repo = svc.repo
    case_id, *_ = repo.create_master_case(
        compute_citizen_hash("first", svc.settings.citizen_hmac_secret), "Roads", "potholes", "Market road", "P2", 72, "Ward 1", None, None, [], report_id="root",
    )
    for report_id in ("east", "west"):
        repo.fold_to_master_case(case_id, "second", 1.5, 5, report_id=report_id, report_summary=report_id,
                                 report_details={"description": f"{report_id} entrance", "ward_or_gp": "Ward 2"})
    client = portal_client(svc)
    path = f"/api/v1/official/cases/{case_id}"
    client.headers.update({"x-portal-role": "DEPARTMENT_OFFICER", "x-portal-department": "Roads"})
    officer = {"operator_id": "officer-4", "actor_role": "DEPARTMENT_OFFICER"}
    closure = {**officer, "status": "CLOSED", "resolution_notes": "Both entrances repaired"}
    assert client.get(path).json()["open_report_count"] == 2
    assert client.post(path + "/reports/root/close", json=officer).status_code == 404
    assert client.post(path + "/reports/unknown/close", json=officer).status_code == 404
    assert client.post(path + "/reports/east/review", json=officer).status_code == 200
    assert client.post(path + "/reports/east/review", json={**officer, "operator_id": "another"}).status_code == 200
    assert client.get(path).json()["open_report_count"] == 2
    assert client.post(path + "/reports/east/close", json={**officer, "resolution_notes": "East entrance repaired"}).status_code == 200
    assert client.post(path + "/reports/east/close", json=officer).status_code == 200
    assert client.post(path + "/reports/east/close", json={**officer, "operator_id": "another"}).status_code == 200
    assert client.post(path + "/status", json=closure).status_code == 409
    assert client.post(path + "/status", headers={"x-portal-role": "DM"}, json={**closure, "actor_role": "DM"}).status_code == 409
    for decision in ("SATISFIED", "NEEDS_TIME"):
        response = client.post(f"/api/v1/citizen/cases/{case_id}/resolution-feedback", json={"decision": decision, "citizen_id": "first"})
        assert response.status_code == 409
    restarted = SQLiteCaseRepository(db_file)
    assert restarted.get_case(case_id)["open_report_count"] == 1
    east = next(r for r in restarted.list_case_reports(case_id) if r["report_id"] == "east")
    assert east["review_started_by"] == "officer-4" and east["review_started_at"]
    assert east["resolution_notes"] == "East entrance repaired"
    assert east["details"]["description"] == "east entrance"
    assert east["closed_by"] == "officer-4" and east["closed_at"]
    assert client.post(path + "/reports/west/close", json=officer).status_code == 200
    assert client.get(path).json()["status"] == "OPEN"
    assert client.post(path + "/status", json=closure).status_code == 200
    repo.reopen_fake_closure(case_id, "third", "Repair failed", 1.5, 5,
                             report_id="new-report", report_summary="Repair failed")
    assert client.get(path).json()["open_report_count"] == 1
    assert client.post(path + "/status", json=closure).status_code == 409


def test_migration_recovers_old_dispatch_receipts_without_double_counting(build_test_service, tmp_path):
    path = str(tmp_path / "old.db")
    repo = build_test_service(db_file=path).repo
    case_id, *_ = repo.create_master_case("first", "Roads", "potholes", "Pothole", "P2", 72, None, None, None, [])
    # Simulate a database from before case_reports stored submission details.
    with repo._lock, repo._conn:
        for column in ("details", "closed_at", "closed_by"):
            repo._conn.execute(f"ALTER TABLE case_reports DROP COLUMN {column}")
        repo._conn.execute("UPDATE case_reports SET created_at = '2026-03-01' WHERE case_id = ?", (case_id,))
    receipt = {"ticket_id": "TKT-1", "metadata": {"case_action": "FOLD", "noted_points": ["School entrance"]}}
    repo.save_dispatch_event("DSP-old", "thread", case_id, "Road desk", False, receipt)
    repo.save_dispatch_event("DSP-new", "thread", case_id, "Road desk", False, receipt)
    with repo._lock, repo._conn:
        repo._conn.execute("UPDATE dispatch_events SET created_at = '2026-02-01' WHERE dispatch_id = 'DSP-old'")
        repo._conn.execute("UPDATE dispatch_events SET created_at = '2026-04-01' WHERE dispatch_id = 'DSP-new'")
    upgraded = SQLiteCaseRepository(path)
    assert upgraded.get_case(case_id)["open_report_count"] == 1
    reports = upgraded.list_case_reports(case_id)
    assert len(reports) == 2
    assert reports[1]["report_id"] == "DSP-old"
    assert reports[1]["summary"] == "School entrance"
    assert reports[1]["details"]["ticket_id"] == "TKT-1"
    assert upgraded.close_case_report(case_id, "DSP-old", "officer", "DEPARTMENT_OFFICER")
    assert SQLiteCaseRepository(path).get_case(case_id)["open_report_count"] == 0


def test_submission_snapshot_keeps_clarification_and_safe_media_names():
    from jansahayak.reports import submission_details

    details = submission_details({
        "raw_payload": {"text": "Blocked drain", "vision": [{"media_type": "photo", "filename": "private/9876543210.jpg"}]},
        "delta_payload": {"audio": {"file_path": "/private/audio.wav"}},
        "conversation_history": [{"role": "citizen", "text": "Blocked drain"}, {"role": "agent", "text": "Where?"},
                                 {"role": "citizen", "text": "Outside the school"}],
    })
    assert details["citizen_text"] == "Blocked drain\nOutside the school"
    assert details["attachments"] == [{"type": "photo", "name": "[PHONE_REDACTED].jpg"}, {"type": "audio"}]

def test_receipt_backfill_also_repairs_already_upgraded_database(build_test_service, tmp_path, monkeypatch):
    path = str(tmp_path / "existing.db")
    repo = build_test_service(db_file=path).repo
    case_id, *_ = repo.create_master_case("first", "Water", "supply", "Original water issue", "P2", 72, "Ward 1", None, None, [])
    repo.fold_to_master_case(case_id, "second", 1.5, 5, report_id="old-linked")
    with repo._conn:
        repo._conn.execute("DELETE FROM case_reports WHERE case_id = ?", (case_id,))
    receipt = {"ticket_id": "TKT-old", "metadata": {"case_action": "FOLD", "noted_points": ["No water at school"]}}
    repo.save_dispatch_event("DSP-old", "thread", case_id, "water desk", False, receipt)
    repaired = SQLiteCaseRepository(path)
    rows = repaired.list_case_reports(case_id)
    assert [(r["kind"], r["summary"]) for r in rows] == [("original", "Original water issue"), ("merged", "No water at school")]
    assert repaired.get_case(case_id)["open_report_count"] == 1
    from types import SimpleNamespace
    svc = build_test_service(db_file=path)
    state = {"master_case_id": case_id, "raw_payload": {"text": "School taps are dry"},
             "triage_output": {"issue_summary": "School water supply"},
             "dispatch_result": {"dispatch_id": "DSP-old"}}
    monkeypatch.setattr(svc.graph, "get_state", lambda config: SimpleNamespace(values=state))
    enriched = svc.get_case_reports(case_id)[1]
    assert enriched["details"]["ticket_id"] == "TKT-old" and enriched["summary"] == "School water supply"
    assert repaired.list_case_reports(case_id)[1]["details"]["citizen_text"] == "School taps are dry"
    assert repaired.close_case_report(case_id, "DSP-old", "officer-1", "DEPARTMENT_OFFICER", "Supply restored")
    restarted = SQLiteCaseRepository(path)
    assert restarted.get_case(case_id)["open_report_count"] == 0
    assert len(restarted.list_case_reports(case_id)) == 2
    assert restarted.list_case_reports(case_id)[1]["resolution_notes"] == "Supply restored"
