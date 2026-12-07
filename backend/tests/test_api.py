"""FastAPI endpoint integration tests for User Portal and Official's Portal."""

from __future__ import annotations

import base64

from fastapi.testclient import TestClient

from jansahayak.api.app import create_app
from conftest import make_jpeg_b64


def test_portal_endpoints_and_multipart_upload(build_test_service) -> None:
    svc = build_test_service()
    client = TestClient(create_app(svc))

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    # 1. Citizen submits report missing location -> clarifies -> ticketed
    sub = client.post(
        "/api/v1/citizen/grievances",
        json={
            "payload": {
                "citizen_id": "portal-user-1",
                "channel": "user_portal",
                "text": "Drain overflowing on main bazaar lane",
            }
        },
    )
    assert sub.status_code == 200
    data = sub.json()
    assert data["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"
    tid = data["thread_id"]

    clar = client.post(
        f"/api/v1/citizen/grievances/{tid}/clarify",
        json={"reply": {"ward_or_gp": "Ward-8", "landmark": "Main Bazaar"}},
    )
    assert clar.status_code == 200
    ticketed = clar.json()
    assert ticketed["status"] == "TICKETED"
    case_id = ticketed["master_case_id"]

    # 2. Multipart file upload endpoint extracts EXIF GPS from uploaded JPEG automatically
    img_bytes = base64.b64decode(make_jpeg_b64(lat_deg=28, lon_deg=77))
    upload_resp = client.post(
        "/api/v1/citizen/grievances/upload",
        data={
            "citizen_id": "portal-user-2",
            "text": "Streetlight not working near MG Road bus stop",
            "ward_or_gp": "Ward-12",
        },
        files=[("media_files", ("photo.jpg", img_bytes, "image/jpeg"))],
    )
    assert upload_resp.status_code == 200
    assert upload_resp.json()["status"] == "TICKETED"

    # 3. Citizen checks grievance status
    status_resp = client.get(f"/api/v1/citizen/grievances/{tid}")
    assert status_resp.status_code == 200
    assert status_resp.json()["master_case_id"] == case_id

    # 4. Official lists cases (ranked by urgency descending + optional department filter), closes case, and checks dashboard
    cases_resp = client.get("/api/v1/official/cases")
    assert cases_resp.status_code == 200
    cases = cases_resp.json()["cases"]
    assert len(cases) == 2
    assert cases[0]["rank"] == 1
    assert cases[0]["urgency_rank"] >= cases[1]["urgency_rank"]
    assert 0.0 < cases[0]["urgency_score"] <= 100.0
    assert cases[0]["urgency_score"] >= cases[1]["urgency_score"]

    sim_resp = client.get("/api/v1/official/cases?simulate_days=3")
    assert sim_resp.status_code == 200
    assert len(sim_resp.json()["cases"]) == 2

    elec_only = client.get("/api/v1/official/cases?department=Electricity+%26+Streetlighting")
    assert elec_only.status_code == 200
    assert len(elec_only.json()["cases"]) == 1
    assert elec_only.json()["cases"][0]["department"] == "Electricity & Streetlighting"

    close_resp = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        json={"status": "CLOSED", "operator_id": "off-1", "resolution_notes": "Cleaned"},
    )
    assert close_resp.status_code == 200
    assert close_resp.json()["status"] == "CLOSED"

    dash = client.get("/api/v1/official/dashboard")
    assert dash.status_code == 200
    assert dash.json()["total_master_cases"] == 2

    audit = client.get("/api/v1/official/audit-feed")
    assert audit.status_code == 200
    assert len(audit.json()["audit_ledger"]) >= 2
