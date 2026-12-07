"""Node 1 privacy utilities: HMAC-SHA256 citizen hashing, PII masking, and text normalization."""

from __future__ import annotations

import hashlib
import hmac
import re

# Regex patterns for PII commonly present in civic grievance reports
_AADHAAR_RE = re.compile(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b")
_PHONE_RE = re.compile(r"(?:\+91[\s-]?)?\b[6-9]\d{9}\b")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PAN_RE = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
_UPI_RE = re.compile(r"\b[A-Za-z0-9._-]{2,}@(?:upi|okaxis|okicici|oksbi|okhdfcbank|ybl|paytm|ibl)\b", re.IGNORECASE)
_NAME_PREFIX_RE = re.compile(r"\b(?:my name is|i am|naam)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})", re.IGNORECASE)


def compute_citizen_hash(citizen_id: str, secret: str) -> str:
    """Derive deterministic non-reversible citizen hash via HMAC-SHA256."""
    normalized = citizen_id.strip().lower().encode("utf-8")
    return hmac.new(secret.encode("utf-8"), normalized, hashlib.sha256).hexdigest()


def mask_pii(text: str) -> tuple[str, int]:
    """Mask PII tokens in citizen text and return (masked_text, redaction_count)."""
    if not text:
        return "", 0

    count = 0

    def _sub(pattern: re.Pattern[str], token: str, s: str) -> str:
        nonlocal count
        s, n = pattern.subn(token, s)
        count += n
        return s

    masked = text
    masked = _sub(_UPI_RE, "[UPI_REDACTED]", masked)
    masked = _sub(_EMAIL_RE, "[EMAIL_REDACTED]", masked)
    masked = _sub(_AADHAAR_RE, "[AADHAAR_REDACTED]", masked)
    masked = _sub(_PHONE_RE, "[PHONE_REDACTED]", masked)
    masked = _sub(_PAN_RE, "[PAN_REDACTED]", masked)

    def _mask_name(match: re.Match[str]) -> str:
        nonlocal count
        count += 1
        full = match.group(0)
        name_part = match.group(1)
        return full.replace(name_part, "[NAME_REDACTED]")

    masked = _NAME_PREFIX_RE.sub(_mask_name, masked)
    return masked, count


def detect_language(text: str, hint: str | None = None) -> str:
    """Lightweight script-based language detector with optional hint."""
    if hint:
        return hint.lower()
    if not text:
        return "unknown"
    # Check Unicode blocks for major Indian scripts
    for ch in text:
        code = ord(ch)
        if 0x0900 <= code <= 0x097F:
            return "hi"  # Devanagari (Hindi/Marathi)
        if 0x0980 <= code <= 0x09FF:
            return "bn"  # Bengali
        if 0x0B80 <= code <= 0x0BFF:
            return "ta"  # Tamil
        if 0x0C00 <= code <= 0x0C7F:
            return "te"  # Telugu
        if 0x0C80 <= code <= 0x0CFF:
            return "kn"  # Kannada
    return "en"


def clean_noise(text: str) -> str:
    """Normalize whitespace and repetitive filler punctuation."""
    if not text:
        return ""
    cleaned = re.sub(r"[!?]{3,}", "!", text)
    cleaned = re.sub(r"\.{3,}", "...", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned
