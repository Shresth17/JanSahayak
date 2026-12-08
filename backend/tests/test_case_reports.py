"""Per-submission summaries behind a merged master case."""

from fastapi.testclient import TestClient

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
    response = TestClient(create_app(service)).get(f"/api/v1/official/cases/{case_id}/reports")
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
