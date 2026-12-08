"""FastAPI endpoint integration tests for User Portal and Official's Portal."""

from __future__ import annotations

import base64

from conftest import portal_client
from jansahayak.privacy import compute_citizen_hash

from jansahayak.api.app import create_app
from conftest import make_jpeg_b64


def test_citizen_can_close_active_case_and_official_sees_it(build_test_service) -> None:
    svc = build_test_service()
    client = portal_client(svc)
    case_id, _, _, _ = svc.repo.create_master_case(
        citizen_hash=compute_citizen_hash("test-citizen", svc.settings.citizen_hmac_secret), department="Public Works & Roads", service="pothole_repair",
        issue_summary="Pothole on the road", urgency="P2", sla_hours=72, ward_or_gp="Ward 1",
        lat=None, lon=None, embedding=[0.0] * 384,
    )
    response = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={"decision": "SATISFIED", "citizen_id": "test-citizen", "comment": "Citizen marked the issue resolved."},
    )
    assert response.status_code == 200
    assert response.json()["status"] == "CLOSED"
    assert response.json()["verification"]["status"] == "SATISFIED"
    official = client.get(f"/api/v1/official/cases/{case_id}")
    assert official.status_code == 200
    assert official.json()["status"] == "CLOSED"


def test_portal_endpoints_and_multipart_upload(build_test_service) -> None:
    svc = build_test_service()
    client = portal_client(svc)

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


def test_official_request_info_and_agent_audit_followup_endpoints(build_test_service) -> None:
    class StubFollowupIntake:
        def evaluate_turn(self, conversation_history, noted_points, canonical, turn):
            return {
                "intent": "ready_to_register",
                "has_actionable_issue": True,
                "has_specific_location": True,
                "user_confirmed_submit": True,
                "noted_points": [canonical.get("merged_description") or "Reported issue"],
                "synthesized_issue": canonical.get("merged_description") or "Reported issue",
                "missing_info": [],
                "assistant_reply_en": "Registering now.",
                "assistant_reply_hi": "दर्ज किया जा रहा है।",
            }

        def craft_followup_demand(self, case_summary, raw_instruction, requested_items):
            return {
                "en": f"Official Request: {raw_instruction}",
                "hi": f"अधिकारी अनुरोध: {raw_instruction}",
            }

        def audit_case_completeness(self, case_summary, location_text, attachments_count, triage_output, existing_followups):
            return {
                "needs_followup": True,
                "requested_items": ["photo_or_meter_bill"],
                "prompt_en": "Agent Audit: Please attach a clear photo of the site landmark.",
                "prompt_hi": "एजेंट जांच: कृपया स्थल की स्पष्ट फ़ोटो संलग्न करें।",
                "rationale": "Missing landmark photo",
            }

        def craft_resolution_report(self, case_data, resolution_notes, operator_id):
            return {
                "report_en": f"Resolved {case_data['case_id']}: {resolution_notes}",
                "report_hi": f"शिकायत {case_data['case_id']} निस्तारित: {resolution_notes}",
            }

    svc = build_test_service()
    svc.adapters.intake_chat = StubFollowupIntake()
    client = portal_client(svc)

    create_resp = client.post(
        "/api/v1/citizen/grievances",
        json={
            "payload": {
                "citizen_id": "followup-cit-1",
                "text": "Drinking water supply contaminated since morning in Ward 4",
                "ward_or_gp": "Ward-4",
                "location": {"lat": 28.62, "lon": 77.21, "source": "device_gps"},
            }
        },
    )
    assert create_resp.status_code == 200
    case_id = create_resp.json()["master_case_id"]
    assert case_id

    # Official demands specific document from citizen via the agent
    req_resp = client.post(
        f"/api/v1/official/cases/{case_id}/request-info",
        json={
            "operator_id": "officer-raj",
            "prompt": "Please share your water connection receipt or photo of dirty water",
            "requested_items": ["water_connection_receipt", "photo"],
            "let_agent_refine": True,
        },
    )
    assert req_resp.status_code == 200
    req_data = req_resp.json()
    assert req_data["request"]["requested_by"] == "official"
    assert req_data["request"]["status"] == "PENDING"
    assert "Official Request:" in req_data["request"]["prompt"]
    assert req_data["case"]["status"] == "IN_PROGRESS"

    # Citizen submits requested document + text response on that unlocked case
    fulfill_resp = client.post(
        f"/api/v1/citizen/cases/{case_id}/followup",
        data={
            "citizen_id": "followup-cit-1",
            "text": "Here is my water consumer bill ID W-4421",
            "request_id": req_data["request"]["request_id"],
        },
        files=[("media_files", ("water_bill.txt", b"Consumer ID: W-4421, Ward 4", "text/plain"))],
    )
    assert fulfill_resp.status_code == 200
    f_data = fulfill_resp.json()
    assert f_data["followup"]["status"] == "FULFILLED"
    assert len(f_data["followup"]["citizen_attachments"]) == 1
    assert f_data["followup"]["citizen_attachments"][0]["media_type"] == "document"

    # Agent autonomous audit detects another missing site photo and opens an agent follow-up
    audit_resp = client.post(
        f"/api/v1/official/cases/{case_id}/agent-audit",
        json={"operator_id": "agent-auditor"},
    )
    assert audit_resp.status_code == 200
    a_data = audit_resp.json()
    assert a_data["needs_followup"] is True
    assert a_data["created_request"]["requested_by"] == "agent"
    assert a_data["created_request"]["status"] == "PENDING"

    # Official saves an inspection note without changing status
    note_resp = client.post(
        f"/api/v1/official/cases/{case_id}/notes",
        json={"operator_id": "officer-raj", "note": "Field team dispatched with valve crew"},
    )
    assert note_resp.status_code == 200
    saved_notes = note_resp.json()["metadata"]["officer_notes"]
    assert any(n["note"] == "Field team dispatched with valve crew" for n in saved_notes)

    # Closing without resolution_notes MUST fail validation (422)
    bad_close = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        json={"status": "CLOSED", "operator_id": "officer-raj", "resolution_notes": ""},
    )
    assert bad_close.status_code == 422

    # Closing WITH resolution_notes succeeds immediately and BackgroundTask stores resolution_report
    good_close = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        json={
            "status": "CLOSED",
            "operator_id": "officer-raj",
            "resolution_notes": "Replaced damaged pipeline joint and restored clean water supply",
        },
    )
    assert good_close.status_code == 200
    assert good_close.json()["status"] == "CLOSED"

    fetched_closed = client.get(f"/api/v1/official/cases/{case_id}")
    assert fetched_closed.status_code == 200
    closed_data = fetched_closed.json()
    report = closed_data["metadata"]["resolution_report"]
    assert "Replaced damaged pipeline joint" in report["report_en"]
    assert "निस्तारित" in report["report_hi"]
    assert closed_data["metadata"]["citizen_verification"]["status"] == "PENDING"
    assert closed_data["metadata"]["citizen_verification"]["round"] == 1

    # 1. Citizen requests time to verify work on-site before giving feedback
    defer_resp = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={"decision": "NEEDS_TIME", "citizen_id": "followup-cit-1", "comment": "Will check tomorrow"},
    )
    assert defer_resp.status_code == 200
    assert defer_resp.json()["status"] == "CLOSED"
    assert defer_resp.json()["verification"]["status"] == "VERIFYING"

    # 2. After checking, citizen is NOT satisfied -> 1st reopen raises urgency & routes back to officer-raj
    reopen_resp = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={
            "decision": "REOPEN",
            "citizen_id": "followup-cit-1",
            "comment": "Water joint is still leaking onto the street",
        },
    )
    assert reopen_resp.status_code == 200
    reopen_data = reopen_resp.json()
    assert reopen_data["status"] == "REOPENED_L2"
    assert reopen_data["verification"]["status"] == "REOPENED"
    assert reopen_data["verification"]["reopen_count"] == 1
    assert reopen_data["verification"]["escalated_to_dm"] is False
    assert reopen_data["verification"]["routed_to_operator"] == "officer-raj"
    assert reopen_data["verification"]["reopen_reason"] == "Water joint is still leaking onto the street"
    assert reopen_data["case"]["base_urgency_score"] == closed_data["base_urgency_score"]
    assert reopen_data["case"]["escalation_level"] >= 2

    # 3. Same official fixes & re-resolves (round 2) -> preserves reopen_count=1
    reclose_resp = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        json={
            "status": "CLOSED",
            "operator_id": "officer-raj",
            "actor_role": "ADMIN",
            "resolution_notes": "Installed new heavy-duty collar clamp and pressure tested zero leaks",
        },
    )
    assert reclose_resp.status_code == 200
    assert reclose_resp.json()["metadata"]["citizen_verification"]["status"] == "PENDING"
    assert reclose_resp.json()["metadata"]["citizen_verification"]["round"] == 2
    assert reclose_resp.json()["metadata"]["citizen_verification"]["reopen_count"] == 1

    # 4. Citizen gives 2nd negative review -> escalates directly to District Magistrate (DM)
    reopen2_resp = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={
            "decision": "REOPEN",
            "citizen_id": "followup-cit-1",
            "comment": "Pipeline burst again the same night",
        },
    )
    assert reopen2_resp.status_code == 200
    r2_data = reopen2_resp.json()
    assert r2_data["status"] == "ESCALATED_DM"
    assert r2_data["verification"]["status"] == "ESCALATED_DM"
    assert r2_data["verification"]["reopen_count"] == 2
    assert r2_data["verification"]["escalated_to_dm"] is True
    assert r2_data["case"]["assigned_queue"] == "DM_ESCALATION_DESK"
    assert r2_data["case"]["urgency"] == closed_data["urgency"]
    assert r2_data["case"]["escalation_level"] >= 3

    audit_feed = client.get("/api/v1/official/audit-feed").json()["dm_audit_feed"]
    assert any(ev["case_id"] == case_id and ev["event_type"] == "REPEAT_NEGATIVE_FEEDBACK_DM_ESCALATION" for ev in audit_feed)

    # 5. Department officer CANNOT close or modify a DM-escalated case
    dept_blocked = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        json={
            "status": "CLOSED",
            "operator_id": "officer-raj",
            "actor_role": "ADMIN",
            "resolution_notes": "Attempted dept closure",
        },
    )
    assert dept_blocked.status_code == 403

    # 6. DM closes the complaint permanently from DM Portal -> citizen CANNOT reopen again
    dm_close = client.post(
        f"/api/v1/official/cases/{case_id}/status",
        headers={"x-portal-role":"DM"},
        json={
            "status": "CLOSED",
            "operator_id": "DM-LKO-01",
            "actor_role": "DM",
            "resolution_notes": "DM supervised full main-line replacement and verified completion on-site",
        },
    )
    assert dm_close.status_code == 200
    dm_case = dm_close.json()
    assert dm_case["status"] == "CLOSED"
    assert dm_case["metadata"]["dm_closed"] is True
    assert dm_case["metadata"]["reopen_locked"] is True
    assert dm_case["metadata"]["citizen_verification"]["status"] == "DM_FINAL_CLOSED"
    assert dm_case["metadata"]["citizen_verification"]["can_reopen"] is False

    # Citizen attempt to reopen after DM closure is rejected (409)
    locked_reopen = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={"decision": "REOPEN", "citizen_id": "followup-cit-1", "comment": "Try reopen"},
    )
    assert locked_reopen.status_code == 409

    # Citizen CAN still acknowledge SATISFIED if submitted directly
    sat_resp = client.post(
        f"/api/v1/citizen/cases/{case_id}/resolution-feedback",
        json={"decision": "SATISFIED", "citizen_id": "followup-cit-1", "comment": "Acknowledged"},
    )
    assert sat_resp.status_code == 200
    assert sat_resp.json()["verification"]["status"] == "SATISFIED"
