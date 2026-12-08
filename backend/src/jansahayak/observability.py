"""LangSmith tracing configuration and privacy-safe instrumentation helpers."""

from __future__ import annotations

import os
from typing import Any

from jansahayak.config import Settings


def configure_langsmith(settings: Settings) -> bool:
    """Configure LangSmith environment variables from Settings.

    Returns True when tracing is enabled with a non-empty API key, False otherwise.
    """
    api_key = settings.langsmith_api_key.strip()
    enabled = bool(settings.langsmith_tracing and api_key)

    os.environ["LANGSMITH_HIDE_INPUTS"] = "true"
    os.environ["LANGSMITH_HIDE_OUTPUTS"] = "true"
    if enabled:
        os.environ["LANGSMITH_TRACING"] = "true"
        os.environ["LANGCHAIN_TRACING_V2"] = "true"
        os.environ["LANGSMITH_API_KEY"] = api_key
        os.environ["LANGCHAIN_API_KEY"] = api_key
        os.environ["LANGSMITH_PROJECT"] = settings.langsmith_project
        os.environ["LANGCHAIN_PROJECT"] = settings.langsmith_project
        os.environ["LANGSMITH_ENDPOINT"] = settings.langsmith_endpoint
    else:
        os.environ["LANGSMITH_TRACING"] = "false"
        os.environ["LANGCHAIN_TRACING_V2"] = "false"

    return enabled


def redact_raw_text_input(inputs: dict[str, Any]) -> dict[str, Any]:
    """Strip unmasked citizen text before sending span inputs to LangSmith."""
    raw_text = str(inputs.get("text") or "")
    return {
        "char_count": len(raw_text),
        "language_hint": inputs.get("language_hint"),
    }


def hide_content(value: Any) -> dict:
    return {}
