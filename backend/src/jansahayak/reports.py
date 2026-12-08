"""Per-submission identity and the officer-visible intake snapshot."""

import hashlib
import json
from pathlib import PureWindowsPath
from typing import Any

from jansahayak.privacy import mask_pii
from jansahayak.state import AgentState


def submission_report_id(state: AgentState, summary: str) -> str:
    """Stable per-submission key prevents retries from duplicating report history."""
    payload = [str(state.get("thread_id") or ""), str(state.get("citizen_hash") or ""), summary]
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False).encode("utf-8")).hexdigest()


def submission_details(state: AgentState) -> dict[str, Any]:
    canonical = state.get("canonical") or {}
    triage = state.get("triage_output") or {}
    location = canonical.get("location") or {}
    raw = state.get("raw_payload") or {}
    delta = state.get("delta_payload") or {}
    citizen_messages = [
        turn["text"] for turn in state.get("conversation_history") or []
        if turn.get("role") == "citizen" and turn.get("text")
    ]
    attachments = []
    for payload in (raw, delta):
        if payload.get("audio"):
            attachments.append({"type": "audio"})
        for media in payload.get("vision") or []:
            item = {"type": media.get("media_type") or "photo"}
            if media.get("filename"):
                item["name"] = mask_pii(PureWindowsPath(media["filename"]).name)[0]
            attachments.append(item)
    details = {
        "description": canonical.get("merged_description"),
        "severity": triage.get("severity_signals") or None,
        "citizen_text": "\n".join(citizen_messages) or raw.get("text"),
        "attachments": attachments or None,
        "transcript": (state.get("audio_result") or {}).get("transcript"),
        "media_description": (state.get("vision_result") or {}).get("caption"),
        "department": triage.get("department"),
        "service": triage.get("service"),
        "ward_or_gp": triage.get("ward_or_gp") or canonical.get("ward_or_gp"),
        "landmark": canonical.get("landmark"),
        "lat": location.get("lat"),
        "lon": location.get("lon"),
        "urgency": triage.get("urgency"),
        "urgency_score": triage.get("urgency_score"),
        "sla_hours": triage.get("sla_hours"),
        "rationale": triage.get("rationale"),
        "channel": state.get("channel"),
        "ticket_id": (state.get("dispatch_result") or {}).get("ticket_id"),
        "queue": (state.get("dispatch_result") or {}).get("queue_name"),
    }
    return {
        key: mask_pii(value)[0] if isinstance(value, str) else value
        for key, value in details.items() if value is not None and value != ""
    }


# Prefer the dispatch/ticket identity. For older snapshots without a ticket ID,
# only recover receipts that predate potentially matching snapshots of the same kind.
LEGACY_DISPATCHES_SQL = """
    WITH receipts AS (
        SELECT d.*, receipt_json ->> 'ticket_id' AS ticket,
               CASE receipt_json -> 'metadata' ->> 'case_action'
                   WHEN 'FOLD' THEN 'merged' WHEN 'FAKE_CLOSURE' THEN 'recurrence'
                   WHEN 'NEW_CASE' THEN 'original' END AS kind
        FROM dispatch_events d WHERE NOT d.is_p0
    ), submissions AS (
        SELECT receipts.*, ROW_NUMBER() OVER (
            PARTITION BY case_id, COALESCE(ticket, dispatch_id) ORDER BY created_at, dispatch_id
        ) AS occurrence FROM receipts WHERE kind IS NOT NULL
    )
    SELECT d.case_id, d.dispatch_id, d.queue_name, d.receipt_json, d.created_at, m.issue_summary,
           CASE WHEN m.status IN ('CLOSED', 'RESOLVED') THEN COALESCE(m.closed_at, m.updated_at) END AS historical_closure
    FROM submissions d JOIN master_cases m ON m.case_id = d.case_id
    WHERE d.occurrence = 1 AND NOT EXISTS (
        SELECT 1 FROM case_reports r WHERE r.case_id = d.case_id AND (
            r.report_id = d.dispatch_id OR (r.details ->> 'ticket_id') = d.ticket OR
            (r.kind = d.kind AND r.report_id NOT LIKE 'DSP-%' AND (
                d.kind = 'original' OR
                ((d.ticket IS NULL OR (r.details ->> 'ticket_id') IS NULL) AND r.created_at <= d.created_at)
            ))
        )
    )
    ORDER BY d.created_at, d.dispatch_id
"""


def historical_dispatch_report(row: Any) -> tuple | None:
    receipt = row["receipt_json"]
    if isinstance(receipt, str):
        receipt = json.loads(receipt)
    meta = receipt.get("metadata") or {}
    kind = {"FOLD": "merged", "FAKE_CLOSURE": "recurrence", "NEW_CASE": "original"}.get(meta.get("case_action"))
    if not kind:
        return None
    notes = " · ".join(str(note) for note in meta.get("noted_points") or [])
    summary = notes or (row["issue_summary"] if kind == "original" else "")
    details = {
        "ticket_id": receipt.get("ticket_id"), "queue": row["queue_name"],
        "department": meta.get("department"), "service": meta.get("service"),
    }
    details = {k: mask_pii(str(v))[0] for k, v in details.items() if v}
    return row["case_id"], row["dispatch_id"], mask_pii(summary)[0], kind, row["created_at"], json.dumps(details), row["historical_closure"] if kind != "original" else None
