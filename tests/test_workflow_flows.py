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
    assert res1["case_action"] == "P0_FAST_PATH"
    assert res1["routing_decision"]["queue_name"] == "P0_ELECTRICITY_CONTROL_ROOM"
    assert res1["dispatch_result"]["emergency_112_warning"] is True
    p0_id = res1["master_case_id"]

    # Second citizen within 200m attaches to same P0 master ID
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

    # Same Citizen 1 reports again -> unique count stays 2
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

    # Official closes the case -> Citizen 3 reports recurrence within 30d -> Fake-Closure L2 + DM Audit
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
