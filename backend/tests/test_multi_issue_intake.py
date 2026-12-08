"""Tests for multi-issue single-chat extraction and multi-department ticket dispatch."""

from __future__ import annotations

from fastapi.testclient import TestClient

from jansahayak.api.app import create_app
from jansahayak.schemas.payload import (
    ClarifyResumeRequest,
    DeltaPayload,
    IntakeRequest,
    RawPayload,
)


def test_multi_issue_conversational_split_routes_water_and_electricity_separately(
    build_test_service,
) -> None:
    class MultiIssueIntakeChat:
        def evaluate_turn(self, conversation_history, noted_points, canonical, turn):
            joined = " ".join(m.get("text", "").lower() for m in conversation_history)
            if "sector c" not in joined and "gomti nagar" not in joined and not canonical.get("ward_or_gp"):
                return {
                    "intent": "incomplete_complaint",
                    "has_actionable_issue": True,
                    "has_specific_location": False,
                    "user_confirmed_submit": False,
                    "noted_points": [
                        "Water supply is not working in the colony",
                        "Electricity has been out for the last 24 hours",
                    ],
                    "synthesized_issue": "Water supply is not working and electricity is gone for 24 hours",
                    "issues": [
                        {
                            "title": "Colony Water Supply Outage",
                            "description": "Water supply is not working in the colony",
                            "department_hint": "Water Supply & Jal Board",
                            "service_hint": "water_pipeline_leak",
                            "hazard_score": 0.45,
                        },
                        {
                            "title": "Electricity Supply Outage",
                            "description": "Electricity has been gone for the last 24 hours",
                            "department_hint": "Electricity & Streetlighting",
                            "service_hint": "power_outage",
                            "hazard_score": 0.45,
                        },
                    ],
                    "missing_info": ["specific_location"],
                    "assistant_reply_en": "I have noted both your water supply issue and the 24-hour power cut. Please share your exact colony, sector, or ward so I can create separate tickets for both departments.",
                    "assistant_reply_hi": "मैंने आपकी जल आपूर्ति और 24 घंटे से बिजली कटौती दोनों समस्याएं नोट कर ली हैं। कृपया अपनी कॉलोनी, सेक्टर या वार्ड का नाम बताएं ताकि दोनों विभागों के लिए अलग-अलग टिकट बनाए जा सकें।",
                    "chat_title_en": "Water Supply & Electricity Outage",
                    "chat_title_hi": "जल आपूर्ति और बिजली कटौती",
                }
            return {
                "intent": "ready_to_register",
                "has_actionable_issue": True,
                "has_specific_location": True,
                "user_confirmed_submit": True,
                "noted_points": [
                    "Water supply not working in Sector C Gomti Nagar",
                    "Electricity gone for 24 hours in Sector C Gomti Nagar",
                ],
                "synthesized_issue": "No water supply and 24-hour electricity outage in Sector C Gomti Nagar",
                "issues": [
                    {
                        "title": "Colony Water Supply Outage",
                        "description": "Water supply is not working in Sector C, Gomti Nagar",
                        "department_hint": "Water Supply & Jal Board",
                        "service_hint": "water_pipeline_leak",
                        "hazard_score": 0.45,
                    },
                    {
                        "title": "Electricity Supply Outage",
                        "description": "Electricity is gone for the last 24 hours in Sector C, Gomti Nagar",
                        "department_hint": "Electricity & Streetlighting",
                        "service_hint": "power_outage",
                        "hazard_score": 0.45,
                    },
                ],
                "missing_info": [],
                "assistant_reply_en": "Thank you, registering separate complaints for Water Supply and Electricity now.",
                "assistant_reply_hi": "धन्यवाद, जल आपूर्ति और बिजली विभाग के लिए अलग-अलग शिकायतें दर्ज की जा रही हैं।",
                "chat_title_en": "Water & Electricity Outage - Sector C",
                "chat_title_hi": "सेक्टर C जल व बिजली कटौती",
            }

        def craft_followup_demand(self, case_summary, raw_instruction, requested_items):
            return {"en": raw_instruction, "hi": raw_instruction}

        def audit_case_completeness(
            self, case_summary, location_text, attachments_count, triage_output, existing_followups
        ):
            return {
                "needs_followup": False,
                "requested_items": [],
                "prompt_en": "",
                "prompt_hi": "",
                "rationale": "",
            }

    svc = build_test_service()
    svc.adapters.intake_chat = MultiIssueIntakeChat()

    turn1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-multi-1",
                text="water supply is not working in my colony and electricity is also gone since last 24 hours",
            )
        )
    )
    assert turn1["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"
    assert turn1["dispatches"] == []

    turn2 = svc.resume_clarification(
        turn1["thread_id"],
        ClarifyResumeRequest(
            reply=DeltaPayload(
                text="Sector C, Gomti Nagar",
                ward_or_gp="Sector C, Gomti Nagar",
            )
        ),
    )
    assert turn2["status"] == "TICKETED"
    assert len(turn2["dispatches"]) == 2

    case_ids = {d["master_case_id"] for d in turn2["dispatches"]}
    depts = {d["triage_output"]["department"] for d in turn2["dispatches"]}
    services = {d["triage_output"]["service"] for d in turn2["dispatches"]}
    assert len(case_ids) == 2
    assert depts == {"Water Supply & Jal Board", "Electricity & Streetlighting"}
    assert services == {"water_pipeline_leak", "power_outage"}

    # Re-reading thread status preserves both dispatches from checkpoint state
    reread = svc.get_thread_status(turn1["thread_id"])
    assert len(reread["dispatches"]) == 2
    assert {d["master_case_id"] for d in reread["dispatches"]} == case_ids


def test_multi_issue_llm_omits_issues_list_falls_back_to_deterministic_split(
    build_test_service,
) -> None:
    class SingleMergedLlmStub:
        def evaluate_turn(self, conversation_history, noted_points, canonical, turn):
            return {
                "intent": "ready_to_register",
                "has_actionable_issue": True,
                "has_specific_location": True,
                "user_confirmed_submit": True,
                "noted_points": ["Water supply down", "Electricity outage 24h"],
                "synthesized_issue": "Water supply is not working in Ward 8 Aliganj and electricity is also gone since last 24 hours",
                "issues": [],
                "missing_info": [],
                "assistant_reply_en": "Registering your issues now.",
                "assistant_reply_hi": "आपकी समस्याएं दर्ज की जा रही हैं।",
                "chat_title_en": "Water & Power Outage",
                "chat_title_hi": "जल और बिजली समस्या",
            }

        def craft_followup_demand(self, case_summary, raw_instruction, requested_items):
            return {"en": raw_instruction, "hi": raw_instruction}

        def audit_case_completeness(
            self, case_summary, location_text, attachments_count, triage_output, existing_followups
        ):
            return {
                "needs_followup": False,
                "requested_items": [],
                "prompt_en": "",
                "prompt_hi": "",
                "rationale": "",
            }

    svc = build_test_service()
    svc.adapters.intake_chat = SingleMergedLlmStub()

    res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-multi-2",
                text="Water supply is not working in Ward 8 Aliganj and electricity is also gone since last 24 hours",
                ward_or_gp="Ward 8 Aliganj",
            )
        )
    )
    assert res["status"] == "TICKETED"
    assert len(res["dispatches"]) == 2
    depts = {d["routing_decision"]["department"] for d in res["dispatches"]}
    assert depts == {"Water Supply & Jal Board", "Electricity & Streetlighting"}


def test_multi_issue_api_submit_routes_separate_department_cases(build_test_service) -> None:
    svc = build_test_service()
    client = TestClient(create_app(svc))

    resp = client.post(
        "/api/v1/citizen/grievances",
        json={
            "payload": {
                "citizen_id": "portal-multi-user",
                "channel": "user_portal",
                "text": "Water supply is not working near Indiranagar Block B and electricity is also gone since last 24 hours",
                "ward_or_gp": "Ward-14 Indiranagar",
            }
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "TICKETED"
    assert len(body["dispatches"]) == 2

    water_cases = client.get("/api/v1/official/cases?department=Water+Supply+%26+Jal+Board").json()["cases"]
    elec_cases = client.get("/api/v1/official/cases?department=Electricity+%26+Streetlighting").json()["cases"]
    water_ids = {c["case_id"] for c in water_cases}
    elec_ids = {c["case_id"] for c in elec_cases}
    dispatched_by_dept = {
        d["triage_output"]["department"]: d["master_case_id"] for d in body["dispatches"]
    }
    assert dispatched_by_dept["Water Supply & Jal Board"] in water_ids
    assert dispatched_by_dept["Electricity & Streetlighting"] in elec_ids
