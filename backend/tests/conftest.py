"""Pytest fixtures providing hermetic test doubles for external model HTTP/weights boundaries."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import re
from fractions import Fraction
from typing import Any

import pytest
from PIL import Image

from jansahayak.adapters.base import AdapterBundle
from jansahayak.adapters.providers import (
    CivicTextAdapter,
    TriageLLMAdapterImpl,
    VLMVisionAdapter,
    WhisperAudioAdapter,
)
from jansahayak.config import Settings
from jansahayak.rules.ontology import DEPARTMENT_ONTOLOGY, detect_civic_signal
from jansahayak.service import JanSahayakService
from jansahayak.storage.sqlite_store import SQLiteCaseRepository


def make_jpeg_b64(lat_deg: int = 28, lon_deg: int = 77) -> str:
    img = Image.new("RGB", (16, 16), color=(100, 150, 200))
    exif = Image.Exif()
    exif[34853] = {
        1: "N",
        2: (Fraction(lat_deg, 1), Fraction(36, 1), Fraction(50, 1)),
        3: "E",
        4: (Fraction(lon_deg, 1), Fraction(12, 1), Fraction(32, 1)),
    }
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    return base64.b64encode(buf.getvalue()).decode("ascii")


def make_wav_b64() -> str:
    # Minimal valid 1-sample RIFF/WAV header + payload
    return base64.b64encode(
        b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80>\x00\x00\x00}\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
    ).decode("ascii")


class LocalTestEmbeddingAdapter:
    """Hermetic 384-d cosine embedding for offline pytest runs (mirrors all-MiniLM-L6-v2 shape)."""

    def __init__(self, dim: int = 384) -> None:
        self.dim = dim
        self._synonyms = {
            "streetlights": "streetlight",
            "street light": "streetlight",
            "street lamp": "streetlight",
            "lamp post": "streetlight",
            "pipe": "pipeline",
            "water pipe": "pipeline",
            "leaking": "leak",
            "burst": "leak",
            "garbage": "garbage",
            "trash": "garbage",
            "waste": "garbage",
            "drain": "drain",
            "sewage": "drain",
        }

    def embed(self, text: str) -> list[float]:
        s = text.lower()
        for k, v in self._synonyms.items():
            s = s.replace(k, f" {v} ")
        tokens = [t for t in re.findall(r"[a-z0-9_]+", s) if t not in {"the", "is", "on", "near", "not", "working"}]
        vec = [0.0] * self.dim
        for tok in tokens or ["empty"]:
            d = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
            idx = int.from_bytes(d[:4], "little") % self.dim
            sign = 1.0 if (d[4] & 1) == 0 else -1.0
            vec[idx] += sign
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]


def _classify_from_text(text: str) -> dict[str, Any]:
    sig = detect_civic_signal(text)
    if sig:
        for dept, services in DEPARTMENT_ONTOLOGY.items():
            if sig["service"] in services:
                pol = services[sig["service"]]
                urgency = "P0" if sig["hazard_score"] >= 0.85 else ("P1" if pol.default_sla_hours <= 24 else "P2")
                urgency_score = 92.0 if urgency == "P0" else (72.0 if urgency == "P1" else 48.0)
                escalates_daily = pol.service in {"pothole_repair", "water_pipeline_leak", "drain_desilting"}
                daily_inc = 5.0 if escalates_daily else 0.0
                return {
                    "service": pol.service,
                    "department": dept,
                    "urgency": urgency,
                    "urgency_score": urgency_score,
                    "daily_urgency_escalation": escalates_daily,
                    "daily_urgency_increment": daily_inc,
                    "escalation_reason": (
                        f"{pol.service} deteriorates or creates compounding safety risk while unseen."
                        if escalates_daily
                        else f"{pol.service} maintains steady baseline severity without daily decay."
                    ),
                    "sla_hours": pol.default_sla_hours,
                    "confidence": 0.92,
                }
    return {
        "service": "general_civic_complaint",
        "department": "General Municipal Grievance",
        "urgency": "P2",
        "urgency_score": 42.0,
        "daily_urgency_escalation": False,
        "daily_urgency_increment": 0.0,
        "escalation_reason": "General complaint stays at steady urgency unless escalated or corroborated.",
        "sla_hours": 72,
        "confidence": 0.72,
    }


@pytest.fixture
def build_test_service(monkeypatch: pytest.MonkeyPatch, tmp_path: Any):
    """Factory creating a real JanSahayakService backed by SQLite + SqliteSaver and patched HTTP calls."""

    def _factory(
        *,
        vision_response: dict[str, Any] | None = None,
        audio_transcript: str = "Dark road near MG Road bus stop due to broken street lamp",
        triage_override_fn: Any | None = None,
        db_file: str | None = None,
    ) -> JanSahayakService:
        db_path = db_file or str(tmp_path / "test_jansahayak.db")
        settings = Settings(
            app_env="test",
            backend_service_token="synthetic-test-credential",
            citizen_hmac_secret="test-secret-32-bytes-minimum-key",
            db_backend="sqlite",
            sqlite_db_path=db_path,
            upload_dir=str(tmp_path / "uploads"),
            llm_provider="ollama",
            embedding_provider="sentence_transformers",
            langsmith_tracing=False,
        )

        class _FakeHTTPResp:
            def __init__(self, payload: dict[str, Any]) -> None:
                self._payload = payload

            def raise_for_status(self) -> None:
                return None

            def json(self) -> dict[str, Any]:
                return self._payload

        def fake_httpx_post(url: str, json: dict[str, Any] | None = None, **kwargs: Any) -> _FakeHTTPResp:
            import json as json_lib

            assert json is not None
            # Bhashini ULCA pipeline config discovery
            if "getModelsPipeline" in url:
                return _FakeHTTPResp(
                    {
                        "pipelineInferenceAPIEndPoint": {
                            "callbackUrl": "https://dhruva-api.bhashini.gov.in/services/inference/pipeline",
                            "inferenceApiKey": {"name": "Authorization", "value": "test-dhruva-key"},
                        },
                        "pipelineResponseConfig": [
                            {"taskType": "asr", "config": [{"serviceId": "ai4bharat/conformer-hi-gpu--t4"}]},
                            {"taskType": "translation", "config": [{"serviceId": "ai4bharat/indictrans-v2-all-gpu--t4"}]},
                        ],
                    }
                )

            # Bhashini Dhruva ASR inference
            if "services/inference/pipeline" in url:
                return _FakeHTTPResp(
                    {
                        "pipelineResponse": [
                            {"taskType": "asr", "output": [{"source": audio_transcript}]}
                        ]
                    }
                )

            model = json.get("model", "")
            messages = json.get("messages", [])
            # Vision call
            if model == settings.ollama_vlm_model:
                v = vision_response or {
                    "caption": "Unlit streetlight pole on MG Road",
                    "detected_issue": "streetlight_repair",
                    "hazard_score": 0.2,
                    "hazard_category": None,
                }
                return _FakeHTTPResp({"message": {"content": json_lib.dumps({"is_civic_image": True, "is_safe_content": True, **v})}})

            # Decode the citizen evidence envelope as the provider would.
            import html
            messages[-1]["content"] = html.unescape(messages[-1]["content"].replace("<citizen_report_data>", "").replace("</citizen_report_data>", ""))
            # Triage LLM call
            if triage_override_fn is not None:
                raw_out = triage_override_fn(messages[-1]["content"])
                return _FakeHTTPResp({"message": {"content": raw_out}})

            user_content = messages[-1]["content"]
            marker = "Canonical multimodal intake:\n"
            canon_part = user_content.split(marker, 1)[1].split("\n\nAttempt", 1)[0]
            canonical = json_lib.loads(canon_part)
            desc = canonical.get("merged_description", "")
            cls = _classify_from_text(desc)
            conflicts = canonical.get("modality_conflicts") or []
            conf = min(cls["confidence"], 0.75) if conflicts else cls["confidence"]
            jurisdiction_clear = bool(canonical.get("has_valid_location"))
            triage_json = {
                "service": cls["service"],
                "department": cls["department"],
                "urgency": cls["urgency"],
                "urgency_score": cls["urgency_score"],
                "daily_urgency_escalation": cls["daily_urgency_escalation"],
                "daily_urgency_increment": cls["daily_urgency_increment"],
                "escalation_reason": cls["escalation_reason"],
                "sla_hours": cls["sla_hours"],
                "confidence": conf if jurisdiction_clear else min(conf, 0.7),
                "jurisdiction_clear": jurisdiction_clear,
                "ward_or_gp": canonical.get("ward_or_gp"),
                "issue_summary": (desc or "Citizen civic grievance")[:250],
                "rationale": "Classified from fused multimodal evidence.",
            }
            return _FakeHTTPResp({"message": {"content": json_lib.dumps(triage_json)}})

        monkeypatch.setattr("httpx.post", fake_httpx_post)

        audio_adapter = WhisperAudioAdapter(provider="whisper_hf")
        monkeypatch.setattr(audio_adapter, "_transcribe", lambda path, language_hint: (audio_transcript, "en"))

        adapters = AdapterBundle(
            audio=audio_adapter,
            vision=VLMVisionAdapter(
                provider="ollama",
                ollama_base_url=settings.ollama_base_url,
                ollama_vlm_model=settings.ollama_vlm_model,
            ),
            text=CivicTextAdapter(),
            triage_llm=TriageLLMAdapterImpl(
                provider="ollama",
                ollama_base_url=settings.ollama_base_url,
                ollama_llm_model=settings.ollama_llm_model,
            ),
            embeddings=LocalTestEmbeddingAdapter(dim=settings.embedding_dim),
        )
        repo = SQLiteCaseRepository(db_path)
        return JanSahayakService(settings=settings, adapters=adapters, repo=repo)

    return _factory


def portal_client(service):
    from fastapi.testclient import TestClient
    from jansahayak.api.app import create_app
    return TestClient(create_app(service), headers={"Authorization": "Bearer " + service.settings.backend_service_token,
                                                   "x-portal-role": "ADMIN"})
