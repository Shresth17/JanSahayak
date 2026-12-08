"""End-to-end LangGraph workflow tests covering all nodes, loops, radar branches, and HITL interrupts."""

from __future__ import annotations

from jansahayak.schemas.payload import (
    AudioInput,
    ClarifyResumeRequest,
    DeltaPayload,
    GeoLocation,
    IntakeRequest,
    ManualTriageResumeRequest,
    OperatorHitlResumeRequest,
    RawPayload,
    VisionInput,
)
from conftest import make_jpeg_b64, make_wav_b64


def test_happy_path_multimodal_parallel_and_new_case(build_test_service) -> None:
    svc = build_test_service()
    res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="+919876543210",
                text="Streetlight not working near MG Road bus stop, contact 9876543210",
                audio=AudioInput(audio_b64=make_wav_b64()),
                vision=[VisionInput(image_b64=make_jpeg_b64())],
                location=GeoLocation(lat=28.6139, lon=77.2090),
                ward_or_gp="Ward-12",
            )
        )
    )
    assert res["status"] == "TICKETED"
    assert res["case_action"] == "NEW_CASE"
    assert res["master_case_id"].startswith("JS-")
    assert res["triage_output"]["department"] == "Electricity & Streetlighting"
    assert res["routing_decision"]["queue_name"] == "QUEUE_ELEC_STREETLIGHT"
    assert res["dispatch_result"]["emergency_112_warning"] is False
    nodes_executed = {entry["node"] for entry in res["audit_log"]}
    assert {"privacy_router", "audio_agent", "vision_agent", "text_normalizer", "cross_modal_fusion"}.issubset(nodes_executed)


def test_p0_emergency_fast_path_and_dedup(build_test_service) -> None:
    svc = build_test_service(
        vision_response={
            "caption": "Snapped live wire sparking on wet street",
            "detected_issue": "high_voltage_hazard",
            "hazard_score": 0.94,
            "hazard_category": "live_electrical_wire",
        }
    )
    res1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-1",
                text="Live wire sparking on the road!",
                vision=[VisionInput(image_b64=make_jpeg_b64())],
                location=GeoLocation(lat=28.6200, lon=77.2100),
            )
        )
    )
    assert res1["status"] == "TICKETED"
    assert res1["is_p0_emergency"] is True
    assert res1["emergency_warning"] is True
    assert res1["case_action"] == "P0_FAST_PATH"
    assert res1["routing_decision"]["queue_name"] == "P0_ELECTRICITY_CONTROL_ROOM"
    assert res1["dispatch_result"]["emergency_112_warning"] is True
    p0_id = res1["master_case_id"]

    # Second citizen with same citizen_id does NOT inflate P0 report_count
    res_repeat = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-1",
                vision=[VisionInput(image_b64=make_jpeg_b64())],
                location=GeoLocation(lat=28.6201, lon=77.2101),
            )
        )
    )
    assert res_repeat["master_case_id"] == p0_id
    assert res_repeat["unique_reporter_count"] == 1

    # Second unique citizen within 200m attaches to same P0 master ID and increments count
    res2 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-2",
                vision=[VisionInput(image_b64=make_jpeg_b64())],
                location=GeoLocation(lat=28.6205, lon=77.2105),
            )
        )
    )
    assert res2["is_p0_emergency"] is True
    assert res2["master_case_id"] == p0_id
    assert res2["unique_reporter_count"] == 2


def test_emergency_warning_does_not_depend_on_gps(build_test_service) -> None:
    svc = build_test_service()
    result = svc.submit_grievance(IntakeRequest(payload=RawPayload(
        citizen_id="citizen-no-gps", text="Live wire sparking on the road",
    )))
    assert result["emergency_warning"] is True
    assert result["is_p0_emergency"] is False
    assert result["status"].startswith("INTERRUPTED")


def test_active_clarification_interrupt_and_persistent_restart_resume(build_test_service, tmp_path) -> None:
    db_file = str(tmp_path / "persistent.db")
    svc1 = build_test_service(db_file=db_file)
    res1 = svc1.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-clarify",
                text="Huge pothole outside main market gate",
            )
        )
    )
    assert res1["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"
    assert "location_or_ward" in res1["pending_interrupt"]["missing_slots"]

    # Simulate server restart with a brand new JanSahayakService instance on the same SQLite DB
    svc2 = build_test_service(db_file=db_file)
    res2 = svc2.resume_clarification(
        res1["thread_id"],
        ClarifyResumeRequest(
            reply=DeltaPayload(
                location=GeoLocation(lat=28.6300, lon=77.2200),
                ward_or_gp="Ward-5",
            )
        ),
    )
    assert res2["status"] == "TICKETED"
    assert res2["triage_output"]["service"] == "pothole_repair"
    turn2_router_logs = [e for e in res2["audit_log"] if e.get("node") == "privacy_router" and e.get("turn") == 2]
    assert turn2_router_logs and turn2_router_logs[0]["delta_only"] is True
    assert turn2_router_logs[0]["active_modalities"] == []


def test_bounded_self_correction_repairs_invalid_json(build_test_service) -> None:
    calls = {"count": 0}

    def flaky_triage(user_msg: str) -> str:
        calls["count"] += 1
        if calls["count"] == 1:
            return '{"service": "pothole_repair", "confidence": 1.5}'
        assert "failed Pydantic schema validation" in user_msg
        return (
            '{"service": "pothole_repair", "department": "Public Works & Roads", "urgency": "P2", '
            '"urgency_score": 50.0, "daily_urgency_escalation": true, "daily_urgency_increment": 5.0, '
            '"escalation_reason": "Road pothole worsens daily until repaired.", '
            '"sla_hours": 72, "confidence": 0.91, "jurisdiction_clear": true, "ward_or_gp": "Ward-5", '
            '"issue_summary": "Big pothole on station road", "rationale": "Fixed schema on retry."}'
        )

    svc = build_test_service(triage_override_fn=flaky_triage)
    res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-selfcorr",
                text="Big pothole on station road",
                location=GeoLocation(lat=28.6400, lon=77.2300),
                ward_or_gp="Ward-5",
            )
        )
    )
    assert res["status"] == "TICKETED"
    nodes = [e["node"] for e in res["audit_log"]]
    assert "self_correction" in nodes


def test_hitl_triage_interrupt_after_max_retries(build_test_service) -> None:
    svc = build_test_service(triage_override_fn=lambda _: "{not valid json")
    res1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="citizen-broken-llm",
                text="Water pipeline leaking near Ward 9 school",
                location=GeoLocation(lat=28.6500, lon=77.2400),
                ward_or_gp="Ward-9",
            )
        )
    )
    assert res1["status"] == "INTERRUPTED_HITL_TRIAGE"
    assert res1["pending_interrupt"]["retries_exhausted"] == 2
    assert len(svc.list_hitl_queue()) == 1

    res2 = svc.resume_manual_triage(
        res1["thread_id"],
        ManualTriageResumeRequest(
            operator_id="op-1",
            triage_json={
                "service": "water_pipeline_leak",
                "department": "Water Supply & Jal Board",
                "urgency": "P1",
                "urgency_score": 72.0,
                "daily_urgency_escalation": True,
                "daily_urgency_increment": 5.0,
                "escalation_reason": "Active pipeline leak wastes water and damages roads daily.",
                "sla_hours": 12,
                "confidence": 1.0,
                "jurisdiction_clear": True,
                "ward_or_gp": "Ward-9",
                "issue_summary": "Water pipeline leaking near Ward 9 school",
                "rationale": "Manual operator triage after LLM schema failure.",
            },
            notes="Verified manually",
        ),
    )
    assert res2["status"] == "TICKETED"
    assert "HUMAN_VERIFIED" in res2["routing_decision"]["policy_tags"]
    assert len(svc.repo.list_triage_corrections()) == 1
    assert len(svc.list_hitl_queue()) == 0


def test_geo_semantic_fold_unique_citizen_and_fake_closure_l2(build_test_service) -> None:
    svc = build_test_service()
    r1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-a",
                text="Broken streetlight on MG Road market",
                location=GeoLocation(lat=28.6139, lon=77.2090),
                ward_or_gp="Ward-12",
            )
        )
    )
    case_id = r1["master_case_id"]
    assert r1["case_action"] == "NEW_CASE"
    assert r1["unique_reporter_count"] == 1

    r2 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-b",
                text="Street lamp not working on MG Road market",
                location=GeoLocation(lat=28.6142, lon=77.2092),
                ward_or_gp="Ward-12",
            )
        )
    )
    assert r2["case_action"] == "FOLD"
    assert r2["master_case_id"] == case_id
    assert r2["unique_reporter_count"] == 2
    assert r2["priority_score"] > r1["priority_score"]

    # Same Citizen 1 reports again -> unique count stays 2 (anti-spam: no priority or urgency boost)
    r3 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-a",
                text="Broken streetlight on MG Road market",
                location=GeoLocation(lat=28.6140, lon=77.2091),
                ward_or_gp="Ward-12",
            )
        )
    )
    assert r3["case_action"] == "FOLD"
    assert r3["unique_reporter_count"] == 2
    assert r3["priority_score"] == r2["priority_score"]
    assert "REPEAT_SAME_CITIZEN_NO_BOOST" in r3["routing_decision"]["policy_tags"]

    # Official closes the case -> Citizen 3 reports recurrence within 30d -> Fake-Closure L2 + DM Audit
    reports = svc.repo.list_case_reports(case_id)
    assert [r["details"]["ward_or_gp"] for r in reports] == ["Ward-12"] * 3
    assert len({r["details"]["ticket_id"] for r in reports}) == 3
    merged = next(r for r in reports if r["kind"] == "merged")
    # Simulate history written by the previous version. The retained intake
    # must be matched to this particular submission, even with identical text.
    with svc.repo._lock, svc.repo._conn:
        svc.repo._conn.execute("UPDATE case_reports SET details = NULL WHERE report_id = ?", (merged["report_id"],))
    recovered = next(r for r in svc.get_case_reports(case_id) if r["report_id"] == merged["report_id"])
    assert recovered["details"] == merged["details"]
    for report in reports:
        if report["kind"] == "merged":
            assert svc.repo.close_case_report(case_id, report["report_id"], "official-9", "DEPARTMENT_OFFICER")
    svc.repo.update_case_status(case_id, status="CLOSED", operator_id="official-9", notes="Marked fixed")
    r4 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-c",
                text="Broken streetlight on MG Road market",
                location=GeoLocation(lat=28.6141, lon=77.2091),
                ward_or_gp="Ward-12",
            )
        )
    )
    assert r4["case_action"] == "FAKE_CLOSURE"
    assert r4["escalation_level"] == 2
    assert r4["routing_decision"]["sla_hours"] <= 12
    audit_feed = svc.repo.list_dm_audit_feed()
    assert len(audit_feed) == 1
    assert audit_feed[0]["case_id"] == case_id


def test_modality_conflict_triggers_hitl_operator_and_override(build_test_service) -> None:
    svc = build_test_service(
        vision_response={
            "caption": "Burst water pipe flooding road",
            "detected_issue": "water_pipeline_leak",
            "hazard_score": 0.4,
            "hazard_category": None,
        }
    )
    r1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-conflict",
                text="Garbage pile overflowing outside temple",
                vision=[VisionInput(image_b64=make_jpeg_b64())],
                location=GeoLocation(lat=28.6600, lon=77.2500),
                ward_or_gp="Ward-3",
            )
        )
    )
    assert r1["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"

    r2 = svc.resume_clarification(
        r1["thread_id"],
        ClarifyResumeRequest(reply=DeltaPayload(landmark="Near Shiva Temple")),
    )
    assert r2["status"] == "INTERRUPTED_HITL_OPERATOR"

    r3 = svc.resume_operator_hitl(
        r1["thread_id"],
        OperatorHitlResumeRequest(
            operator_id="officer-77",
            action="override",
            department="Water Supply & Jal Board",
            service="water_pipeline_leak",
            urgency="P1",
            sla_hours=12,
            resolve_conflict=True,
            notes="Photo confirms burst pipeline is primary issue",
        ),
    )
    assert r3["status"] == "TICKETED"
    assert r3["routing_decision"]["queue_name"] == "QUEUE_JAL_PIPELINE"
    assert "HITL_OPERATOR_OVERRIDE" in r3["routing_decision"]["policy_tags"]


def test_geo_semantic_ward_gp_fallback_without_gps(build_test_service) -> None:
    svc = build_test_service()
    r1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="ward-cit-1",
                text="Garbage pile not collected near Panchayat Bhavan",
                ward_or_gp="GP-Rampur",
            )
        )
    )
    assert r1["status"] == "TICKETED"
    assert r1["case_action"] == "NEW_CASE"
    case_id = r1["master_case_id"]

    r2 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="ward-cit-2",
                text="Garbage pile not collected near Panchayat Bhavan",
                ward_or_gp="GP-Rampur",
            )
        )
    )
    assert r2["status"] == "TICKETED"
    assert r2["case_action"] == "FOLD"
    assert r2["master_case_id"] == case_id
    assert r2["unique_reporter_count"] == 2


def test_bhashini_ulca_pipeline_discovery_and_caching(monkeypatch) -> None:
    from jansahayak.adapters.providers import BhashiniAudioAdapter

    calls: list[str] = []

    class _Resp:
        def __init__(self, payload: dict) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return self._payload

    def fake_post(url: str, **kwargs):
        calls.append(url)
        if "getModelsPipeline" in url:
            return _Resp(
                {
                    "pipelineInferenceAPIEndPoint": {
                        "callbackUrl": "https://dhruva-api.bhashini.gov.in/services/inference/pipeline",
                        "inferenceApiKey": {"name": "Authorization", "value": "dhruva-key"},
                    },
                    "pipelineResponseConfig": [
                        {"taskType": "asr", "config": [{"serviceId": "ai4bharat/conformer-hi"}]},
                        {"taskType": "translation", "config": [{"serviceId": "ai4bharat/indictrans"}]},
                    ],
                }
            )
        return _Resp(
            {
                "pipelineResponse": [
                    {"taskType": "asr", "output": [{"source": "मेरा नाम अमित है 9876543210 स्ट्रीट लाइट खराब है"}]},
                    {"taskType": "translation", "output": [{"target": "Streetlight is not working contact 9876543210"}]},
                ]
            }
        )

    monkeypatch.setattr("httpx.post", fake_post)
    adapter = BhashiniAudioAdapter(
        user_id="uid-1",
        ulca_api_key="ulca-key",
        default_language="hi",
        translate_to_en=True,
    )
    out1 = adapter.process(AudioInput(audio_b64=make_wav_b64()), language_hint="hi")
    out2 = adapter.process(AudioInput(audio_b64=make_wav_b64()), language_hint="hi")

    assert "9876543210" not in out1.transcript
    assert out1.extracted_issue == "streetlight_repair"
    # Second call reuses cached ULCA config (2 calls on first run, 1 inference call on second run)
    assert len(calls) == 3
    assert calls.count("https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline") == 1


def test_audio_provider_registry_switches_whisper_and_bhashini() -> None:
    from jansahayak.adapters.providers import BhashiniAudioAdapter, WhisperAudioAdapter
    from jansahayak.adapters.registry import build_adapters
    from jansahayak.config import Settings

    whisper_bundle = build_adapters(Settings(audio_provider="whisper_hf", citizen_hmac_secret="x"))
    bhashini_bundle = build_adapters(Settings(audio_provider="bhashini", citizen_hmac_secret="x"))
    assert isinstance(whisper_bundle.audio, WhisperAudioAdapter)
    assert isinstance(bhashini_bundle.audio, BhashiniAudioAdapter)


def test_corroboration_escalates_urgency_and_ranks_official_cases(build_test_service) -> None:
    svc = build_test_service()

    # Case A: P2 streetlight reported by 1 citizen, then repeated by SAME citizen (must NOT escalate)
    a1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="spammer-1",
                text="Broken streetlight near Ward 10 school gate",
                location=GeoLocation(lat=28.6100, lon=77.2000),
                ward_or_gp="Ward-10",
            )
        )
    )
    case_a = a1["master_case_id"]
    assert a1["routing_decision"]["urgency"] == "P2"
    assert a1["priority_score"] == 2.0

    for _ in range(2):
        repeat = svc.submit_grievance(
            IntakeRequest(
                payload=RawPayload(
                    citizen_id="spammer-1",
                    text="Broken streetlight near Ward 10 school gate",
                    location=GeoLocation(lat=28.6100, lon=77.2000),
                    ward_or_gp="Ward-10",
                )
            )
        )
        assert repeat["master_case_id"] == case_a
        assert repeat["unique_reporter_count"] == 1
        assert repeat["priority_score"] == 2.0
        assert repeat["routing_decision"]["urgency"] == "P2"
        assert "REPEAT_SAME_CITIZEN_NO_BOOST" in repeat["routing_decision"]["policy_tags"]

    # Case B: Single-citizen P1 water leak (higher urgency than 1-citizen P2 Case A)
    b1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="water-cit-1",
                text="Water pipeline burst near Sector 2 market",
                location=GeoLocation(lat=28.7000, lon=77.3000),
                ward_or_gp="Ward-2",
            )
        )
    )
    case_b = b1["master_case_id"]
    assert b1["routing_decision"]["urgency"] == "P1"

    # Before Case A gets more unique citizens: Case B (P1) must rank #1 above Case A (P2)
    ranked_1 = svc.repo.list_cases()
    assert [c["case_id"] for c in ranked_1] == [case_b, case_a]
    assert ranked_1[0]["rank"] == 1 and ranked_1[0]["urgency"] == "P1"
    assert ranked_1[1]["rank"] == 2 and ranked_1[1]["urgency"] == "P2"

    # Now 4 more UNIQUE citizens corroborate Case A -> 3rd upgrades P2->P1, 5th upgrades P1->P0!
    for idx, cid in enumerate(("uniq-2", "uniq-3", "uniq-4", "uniq-5"), start=2):
        fold = svc.submit_grievance(
            IntakeRequest(
                payload=RawPayload(
                    citizen_id=cid,
                    text="Street lamp not working near Ward 10 school gate",
                    location=GeoLocation(lat=28.6101, lon=77.2001),
                    ward_or_gp="Ward-10",
                )
            )
        )
        assert fold["master_case_id"] == case_a
        assert fold["unique_reporter_count"] == idx
        if idx == 3:
            assert fold["routing_decision"]["urgency"] == "P1"
            assert fold["routing_decision"]["sla_hours"] <= 24
            assert "CORROBORATION_URGENCY_ESCALATED" in fold["routing_decision"]["policy_tags"]
        if idx == 5:
            assert fold["routing_decision"]["urgency"] == "P0"
            assert fold["routing_decision"]["sla_hours"] <= 2

    # Now Case A (P0, 5 unique citizens) must rank #1 above Case B (P1, 1 citizen)
    ranked_2 = svc.repo.list_cases()
    assert [c["case_id"] for c in ranked_2] == [case_a, case_b]
    assert ranked_2[0]["urgency"] == "P0"
    assert ranked_2[0]["urgency_rank"] == 4
    assert ranked_2[0]["unique_reporter_count"] == 5
    reports = svc.repo.list_case_reports(case_a)
    assert len(reports) == 7  # Original, two repeat reports, and four other citizens.
    assert sum(report["kind"] == "merged" for report in reports) == 6
    assert 0.0 < ranked_2[0]["urgency_score"] <= 100.0
    assert ranked_2[0]["urgency_score"] > ranked_2[1]["urgency_score"]


def test_daily_urgency_escalation_and_freeze_on_work_started(build_test_service) -> None:
    import json
    from datetime import datetime, timedelta, timezone

    def custom_triage(user_msg: str) -> str:
        canon = json.loads(user_msg.split("Canonical multimodal intake:\n", 1)[1].split("\n\nAttempt", 1)[0])
        desc = (canon.get("merged_description") or "").lower()
        if "air pollution" in desc:
            return json.dumps(
                {
                    "service": "general_civic_complaint",
                    "department": "General Municipal Grievance",
                    "urgency": "P2",
                    "urgency_score": 58.0,
                    "daily_urgency_escalation": False,
                    "daily_urgency_increment": 0.0,
                    "escalation_reason": "Chronic air pollution baseline urgency stays constant over days.",
                    "sla_hours": 72,
                    "confidence": 0.89,
                    "jurisdiction_clear": True,
                    "ward_or_gp": canon.get("ward_or_gp"),
                    "issue_summary": "Chronic air pollution and smog in ward",
                    "rationale": "Chronic pollution without acute structural decay.",
                }
            )
        return json.dumps(
            {
                "service": "pothole_repair",
                "department": "Public Works & Roads",
                "urgency": "P2",
                "urgency_score": 45.0,
                "daily_urgency_escalation": True,
                "daily_urgency_increment": 10.0,
                "escalation_reason": "Damaged school building / big pothole poses worsening safety hazard daily.",
                "sla_hours": 72,
                "confidence": 0.93,
                "jurisdiction_clear": True,
                "ward_or_gp": canon.get("ward_or_gp"),
                "issue_summary": "Damaged school road pothole hazard",
                "rationale": "Needs urgent repair before deterioration escalates.",
            }
        )

    svc = build_test_service(triage_override_fn=custom_triage)

    # Case 1: Air pollution -> higher initial score (58/100) but NO daily escalation
    air_res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="air-cit-1",
                text="Air pollution dust and smog problem in Sector 4",
                location=GeoLocation(lat=28.6100, lon=77.2100),
                ward_or_gp="Ward-4",
            )
        )
    )
    air_case = air_res["master_case_id"]
    assert air_res["routing_decision"]["urgency_score"] == 58.0
    assert air_res["routing_decision"]["daily_urgency_escalation"] is False
    assert air_res["routing_decision"]["daily_urgency_increment"] == 1.0
    assert "ANTI_STARVATION_AGING" in air_res["routing_decision"]["policy_tags"]

    # Case 2: The model proposes 10/day, but the backend limits it to 3/day.
    school_res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="school-cit-1",
                text="Big pothole near damaged school building gate",
                location=GeoLocation(lat=28.6900, lon=77.2900),
                ward_or_gp="Ward-8",
            )
        )
    )
    school_case = school_res["master_case_id"]
    assert school_res["routing_decision"]["urgency_score"] == 45.0
    assert school_res["routing_decision"]["daily_urgency_escalation"] is True
    assert school_res["routing_decision"]["daily_urgency_increment"] == 3.0

    # Day 0: Air pollution (58) ranks #1 above pothole (45)
    now = datetime.now(timezone.utc)
    day0 = svc.repo.list_cases(as_of=now)
    assert [c["case_id"] for c in day0] == [air_case, school_case]

    # Day 2 unseen: the school case gains 6 points and air pollution gains 2.
    day2 = svc.repo.list_cases(as_of=now + timedelta(days=2, minutes=1))
    assert [c["case_id"] for c in day2] == [air_case, school_case]
    assert day2[0]["urgency_score"] == 60.0
    assert day2[0]["daily_urgency_added"] == 2.0
    assert day2[1]["urgency_score"] == 51.0
    assert day2[1]["urgency"] == "P2"
    assert day2[1]["days_unseen"] == 2

    # Anti-starvation: after 15 days unseen, air pollution climbs to 58 + 15 * 1 = 73.0 (P1) so it is never starved
    day15_air = svc.repo.get_case(air_case, as_of=now + timedelta(days=15, minutes=1))
    assert day15_air is not None
    assert day15_air["urgency_score"] == 73.0
    assert day15_air["urgency"] == "P1"

    # Day 4 unseen: the school case remains P2; by day 20 it reaches the ceiling.
    day4_school = svc.repo.get_case(school_case, as_of=now + timedelta(days=4, minutes=1))
    assert day4_school is not None
    assert day4_school["urgency_score"] == 57.0
    assert day4_school["urgency"] == "P2"

    day20_school = svc.repo.get_case(school_case, as_of=now + timedelta(days=20))
    assert day20_school is not None
    assert day20_school["urgency_score"] == 100.0

    # Official starts work (IN_PROGRESS): accrued score at work start freezes daily aging for both explicit and anti-starvation cases
    updated = svc.repo.update_case_status(
        school_case,
        status="IN_PROGRESS",
        operator_id="off-1",
        notes="Repair crew dispatched",
    )
    assert updated is not None
    assert updated["work_started_at"] is not None
    frozen_score = updated["urgency_score"]
    future_after_start = svc.repo.get_case(school_case, as_of=now + timedelta(days=15))
    assert future_after_start is not None
    assert future_after_start["urgency_score"] == frozen_score
    assert future_after_start["daily_urgency_added"] == 0.0

    updated_air = svc.repo.update_case_status(
        air_case,
        status="IN_PROGRESS",
        operator_id="off-1",
        notes="Inspection started",
    )
    assert updated_air is not None
    frozen_air_score = updated_air["urgency_score"]
    future_air = svc.repo.get_case(air_case, as_of=now + timedelta(days=30))
    assert future_air is not None
    assert future_air["urgency_score"] == frozen_air_score
    assert future_air["daily_urgency_added"] == 0.0


def test_self_correction_rejects_invalid_daily_escalation_combo(build_test_service) -> None:
    attempts = {"count": 0}

    def invalid_escalation_then_valid(_: str) -> str:
        attempts["count"] += 1
        if attempts["count"] == 1:
            return (
                '{"service": "pothole_repair", "department": "Public Works & Roads", "urgency": "P2", '
                '"urgency_score": 50.0, "daily_urgency_escalation": false, "daily_urgency_increment": 8.0, '
                '"sla_hours": 72, "confidence": 0.9, "jurisdiction_clear": true, "ward_or_gp": "Ward-5", '
                '"issue_summary": "Big pothole", "rationale": "Contradictory increment."}'
            )
        return (
            '{"service": "pothole_repair", "department": "Public Works & Roads", "urgency": "P2", '
            '"urgency_score": 50.0, "daily_urgency_escalation": true, "daily_urgency_increment": 8.0, '
            '"escalation_reason": "Pothole requires daily escalation.", '
            '"sla_hours": 72, "confidence": 0.9, "jurisdiction_clear": true, "ward_or_gp": "Ward-5", '
            '"issue_summary": "Big pothole", "rationale": "Fixed escalation flags."}'
        )

    svc = build_test_service(triage_override_fn=invalid_escalation_then_valid)
    res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-esc-check",
                text="Big pothole on Ward 5 main road",
                location=GeoLocation(lat=28.6400, lon=77.2300),
                ward_or_gp="Ward-5",
            )
        )
    )
    assert res["status"] == "TICKETED"
    assert attempts["count"] == 2
    assert "self_correction" in [e["node"] for e in res["audit_log"]]


def test_multi_turn_conversational_intake_never_tickets_greeting(build_test_service) -> None:
    class StubIntakeChat:
        def evaluate_turn(self, conversation_history, noted_points, canonical, turn):
            latest = conversation_history[-1]["text"].lower() if conversation_history else ""
            if "hii" in latest and turn == 1:
                return {
                    "intent": "greeting_or_chitchat",
                    "has_actionable_issue": False,
                    "has_specific_location": False,
                    "user_confirmed_submit": False,
                    "noted_points": [],
                    "synthesized_issue": "",
                    "missing_info": ["issue_description"],
                    "assistant_reply_en": "Hello! How can I help you with a civic issue today?",
                    "assistant_reply_hi": "नमस्ते! आज मैं आपकी किस नागरिक समस्या में मदद कर सकता हूँ?",
                }
            if "water" in latest and "ward" not in latest:
                return {
                    "intent": "incomplete_complaint",
                    "has_actionable_issue": True,
                    "has_specific_location": False,
                    "user_confirmed_submit": False,
                    "noted_points": ["Water pipeline burst outside house"],
                    "synthesized_issue": "Water pipeline burst outside house",
                    "missing_info": ["specific_location", "duration"],
                    "assistant_reply_en": "I noted that a water pipe is burst outside your house. Could you share the exact ward/locality and how long this has been happening?",
                    "assistant_reply_hi": "मैंने नोट किया है कि आपके घर के बाहर पानी की पाइप फटी है। कृपया सटीक वार्ड/स्थान और यह समस्या कब से है, बताएं।",
                }
            return {
                "intent": "ready_to_register",
                "has_actionable_issue": True,
                "has_specific_location": True,
                "user_confirmed_submit": True,
                "noted_points": [
                    "Water pipeline burst outside house",
                    "Location: Ward 12 Gomti Nagar near Shiv Mandir (since 2 days)",
                ],
                "synthesized_issue": "Water pipeline burst since 2 days at Ward 12 Gomti Nagar near Shiv Mandir",
                "missing_info": [],
                "assistant_reply_en": "Thank you, registering your complaint now.",
                "assistant_reply_hi": "धन्यवाद, आपकी शिकायत दर्ज की जा रही है।",
            }

        def craft_followup_demand(self, case_summary, raw_instruction, requested_items):
            return {"en": raw_instruction, "hi": raw_instruction}

        def audit_case_completeness(self, case_summary, location_text, attachments_count, triage_output, existing_followups):
            return {"needs_followup": False, "requested_items": [], "prompt_en": "", "prompt_hi": "", "rationale": ""}

    svc = build_test_service()
    svc.adapters.intake_chat = StubIntakeChat()

    # Turn 1: Greeting even with profile default ward_or_gp MUST NOT create a ticket
    t1 = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="cit-chat-1",
                text="hii",
                ward_or_gp="Lucknow",
            )
        )
    )
    assert t1["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"
    assert t1["master_case_id"] is None
    assert "civic issue" in t1["pending_interrupt"]["prompt"]

    # Turn 2: Partial grievance -> agent notes point and asks for location/duration
    t2 = svc.resume_clarification(
        t1["thread_id"],
        ClarifyResumeRequest(reply=DeltaPayload(text="Water pipe burst outside my house")),
    )
    assert t2["status"] == "INTERRUPTED_ACTIVE_CLARIFICATION"
    assert t2["noted_points"] == ["Water pipeline burst outside house"]

    # Turn 3: Specific location given -> agent proceeds to triage and registers ticket
    t3 = svc.resume_clarification(
        t1["thread_id"],
        ClarifyResumeRequest(
            reply=DeltaPayload(
                text="Ward 12 Gomti Nagar near Shiv Mandir, since 2 days",
                ward_or_gp="Ward 12 Gomti Nagar",
            )
        ),
    )
    assert t3["status"] == "TICKETED"
    assert t3["master_case_id"] is not None
    assert len(t3["noted_points"]) == 2


def test_anti_starvation_default_increment_promotes_old_low_urgency_case(build_test_service) -> None:
    import json
    from datetime import datetime, timedelta, timezone

    def triage_by_keyword(user_msg: str) -> str:
        canon = json.loads(user_msg.split("Canonical multimodal intake:\n", 1)[1].split("\n\nAttempt", 1)[0])
        desc = (canon.get("merged_description") or "").lower()
        if "park bench" in desc:
            return json.dumps(
                {
                    "service": "park_maintenance",
                    "department": "General Municipal Grievance",
                    "urgency": "P3",
                    "urgency_score": 20.0,
                    "daily_urgency_escalation": False,
                    "daily_urgency_increment": 0.0,
                    "escalation_reason": "Routine non-urgent request.",
                    "sla_hours": 168,
                    "confidence": 0.9,
                    "jurisdiction_clear": True,
                    "ward_or_gp": canon.get("ward_or_gp"),
                    "issue_summary": "Broken park bench repainting needed",
                    "rationale": "Low urgency non-escalating issue.",
                }
            )
        return json.dumps(
            {
                "service": "general_civic_complaint",
                "department": "General Municipal Grievance",
                "urgency": "P2",
                "urgency_score": 50.0,
                "daily_urgency_escalation": False,
                "daily_urgency_increment": 0.0,
                "sla_hours": 72,
                "confidence": 0.9,
                "jurisdiction_clear": True,
                "ward_or_gp": canon.get("ward_or_gp"),
                "issue_summary": "New medium priority municipal complaint",
                "rationale": "Fresh P2 issue arriving weeks later.",
            }
        )

    svc = build_test_service(triage_override_fn=triage_by_keyword)

    # 1. File a low-urgency P3 case with daily_urgency_escalation=False (starts at score=20.0)
    old_res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="starve-p3",
                text="Broken park bench paint peeling in Sector 9 park",
                location=GeoLocation(lat=28.61, lon=77.21),
                ward_or_gp="Ward-9",
            )
        )
    )
    old_case_id = old_res["master_case_id"]
    assert old_res["routing_decision"]["daily_urgency_increment"] == 1.0

    # Backdate the P3 case anchor by 40 days to simulate waiting unseen while a fresh P2 arrives today
    past_40d = (datetime.now(timezone.utc) - timedelta(days=40, minutes=1)).isoformat()
    with svc.repo._lock, svc.repo._conn:
        svc.repo._conn.execute(
            "UPDATE master_cases SET created_at = ?, aging_anchor_at = ? WHERE case_id = ?",
            (past_40d, past_40d, old_case_id),
        )

    new_res = svc.submit_grievance(
        IntakeRequest(
            payload=RawPayload(
                citizen_id="fresh-p2",
                text="New medium priority community hall complaint in Sector 2",
                location=GeoLocation(lat=28.67, lon=77.27),
                ward_or_gp="Ward-2",
            )
        )
    )
    new_case_id = new_res["master_case_id"]

    ranked = svc.repo.list_cases()
    # Aged P3 (20 + 40 * 1.0 = 60.0) MUST rank above fresh P2 (50.0) instead of starving
    assert [c["case_id"] for c in ranked] == [old_case_id, new_case_id]
    assert ranked[0]["urgency_score"] == 60.0
    assert ranked[0]["urgency"] == "P2"
    assert ranked[0]["anti_starvation_default"] is True
    assert ranked[1]["urgency_score"] == 50.0
