"""Tests for LangSmith configuration and privacy-safe span input redaction."""

from __future__ import annotations

import os

from fastapi.testclient import TestClient

from jansahayak.api.app import create_app
from jansahayak.config import Settings
from jansahayak.observability import configure_langsmith, redact_raw_text_input


def test_configure_langsmith_enables_when_key_present(monkeypatch) -> None:
    for var in (
        "LANGSMITH_TRACING",
        "LANGCHAIN_TRACING_V2",
        "LANGSMITH_API_KEY",
        "LANGCHAIN_API_KEY",
        "LANGSMITH_PROJECT",
        "LANGCHAIN_PROJECT",
        "LANGSMITH_ENDPOINT",
    ):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("LANGSMITH_PROJECT", "placeholder")
    monkeypatch.setenv("LANGCHAIN_PROJECT", "placeholder")
    monkeypatch.setenv("LANGSMITH_TRACING", "false")
    monkeypatch.setenv("LANGCHAIN_TRACING_V2", "false")
    monkeypatch.setenv("LANGSMITH_API_KEY", "")
    monkeypatch.setenv("LANGCHAIN_API_KEY", "")
    monkeypatch.setenv("LANGSMITH_ENDPOINT", "")

    settings = Settings(
        citizen_hmac_secret="x",
        langsmith_tracing=True,
        langsmith_api_key="lsv2_pt_test_key",
        langsmith_project="jansahayak-test-proj",
    )
    enabled = configure_langsmith(settings)
    assert enabled is True
    assert os.environ["LANGSMITH_TRACING"] == "true"
    assert os.environ["LANGCHAIN_TRACING_V2"] == "true"
    assert os.environ["LANGSMITH_PROJECT"] == "jansahayak-test-proj"


def test_configure_langsmith_disables_without_key(monkeypatch) -> None:
    monkeypatch.delenv("LANGSMITH_TRACING", raising=False)
    monkeypatch.delenv("LANGCHAIN_TRACING_V2", raising=False)
    settings = Settings(
        citizen_hmac_secret="x",
        langsmith_tracing=True,
        langsmith_api_key="",
    )
    enabled = configure_langsmith(settings)
    assert enabled is False
    assert os.environ["LANGSMITH_TRACING"] == "false"
    assert os.environ["LANGCHAIN_TRACING_V2"] == "false"


def test_redact_raw_text_input_strips_unmasked_text() -> None:
    redacted = redact_raw_text_input(
        {"text": "My phone is +919876543210 and Aadhaar 1234 5678 9012", "language_hint": "en"}
    )
    assert "9876543210" not in str(redacted)
    assert "1234 5678 9012" not in str(redacted)
    assert redacted["char_count"] > 0
    assert redacted["language_hint"] == "en"


def test_health_reports_langsmith_fields(build_test_service) -> None:
    svc = build_test_service()
    client = TestClient(create_app(svc))
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert "langsmith_enabled" in body
    assert body["langsmith_project"] == "jansahayak-civic-agent"
