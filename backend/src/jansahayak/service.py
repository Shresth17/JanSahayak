"""Service layer wrapping persistent LangGraph execution, interrupt/resume handling, and repository access."""

from __future__ import annotations

import sqlite3
import uuid
from pathlib import Path
from typing import Any

from langgraph.types import Command

from jansahayak.adapters.base import AdapterBundle
from jansahayak.adapters.registry import build_adapters
from jansahayak.config import Settings, get_settings
from jansahayak.graph import build_jansahayak_graph
from jansahayak.observability import configure_langsmith
from jansahayak.schemas.payload import (
    ClarifyResumeRequest,
    IntakeRequest,
    ManualTriageResumeRequest,
    OperatorHitlResumeRequest,
)
from jansahayak.storage.base import CaseRepository
from jansahayak.storage.factory import build_repository


def build_persistent_checkpointer(settings: Settings) -> Any:
    """Create a persistent LangGraph checkpointer backed by PostgreSQL or SQLite."""
    if settings.db_backend == "postgres":
        import psycopg
        from psycopg.rows import dict_row
        from langgraph.checkpoint.postgres import PostgresSaver

        conn = psycopg.Connection.connect(
            settings.database_url,
            autocommit=True,
            prepare_threshold=0,
            row_factory=dict_row,
        )
        saver = PostgresSaver(conn)
        saver.setup()
        return saver

    from langgraph.checkpoint.sqlite import SqliteSaver

    db_path = settings.sqlite_db_path
    if db_path != ":memory:":
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, check_same_thread=False)
    saver = SqliteSaver(conn)
    saver.setup()
    return saver


class JanSahayakService:
    """High-level facade used by User Portal and Official's Portal APIs."""

    def __init__(
        self,
        settings: Settings | None = None,
        adapters: AdapterBundle | None = None,
        repo: CaseRepository | None = None,
        checkpointer: Any | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        if not self.settings.citizen_hmac_secret:
            raise ValueError(
                "CITIZEN_HMAC_SECRET must be set in .env before starting JanSahayakService."
            )
        self.langsmith_enabled = configure_langsmith(self.settings)
        self.adapters = adapters or build_adapters(self.settings)
        self.repo = repo or build_repository(self.settings)
        self.checkpointer = checkpointer or build_persistent_checkpointer(self.settings)
        self.graph = build_jansahayak_graph(
            settings=self.settings,
            adapters=self.adapters,
            repo=self.repo,
            checkpointer=self.checkpointer,
        )

    def _config(
        self,
        thread_id: str,
        run_name: str | None = None,
        tags: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cfg: dict[str, Any] = {"configurable": {"thread_id": thread_id}}
        if run_name:
            cfg["run_name"] = run_name
        if tags:
            cfg["tags"] = tags
        base_meta: dict[str, Any] = {
            "thread_id": thread_id,
            "llm_provider": self.settings.llm_provider,
            "audio_provider": self.settings.audio_provider,
            "db_backend": self.settings.db_backend,
        }
        if metadata:
            base_meta.update(metadata)
        cfg["metadata"] = base_meta
        return cfg

    def _inspect_thread(self, thread_id: str, persist: bool = True) -> dict[str, Any]:
        cfg = self._config(thread_id)
        snapshot = self.graph.get_state(cfg)
        values = dict(snapshot.values or {})
        pending_interrupt: dict[str, Any] | None = None

        for task in getattr(snapshot, "tasks", ()) or ():
            interrupts = getattr(task, "interrupts", ()) or ()
            if interrupts:
                val = getattr(interrupts[0], "value", None)
                if isinstance(val, dict):
                    pending_interrupt = val
                    break

        itype = pending_interrupt.get("interrupt_type") if pending_interrupt else None
        if pending_interrupt:
            status = f"INTERRUPTED_{itype}" if itype else "INTERRUPTED"
        elif values.get("dispatch_result"):
            status = "TICKETED"
        else:
            status = values.get("status") or "UNKNOWN"

        if persist and status != "UNKNOWN":
            self.repo.upsert_thread(
                thread_id=thread_id,
                status=status,
                interrupt_type=itype,
                master_case_id=values.get("master_case_id"),
            )

        return {
            "thread_id": thread_id,
            "status": status,
            "pending_interrupt": pending_interrupt,
            "master_case_id": values.get("master_case_id"),
            "case_action": values.get("case_action"),
            "noted_points": values.get("noted_points") or [],
            "conversation_history": values.get("conversation_history") or [],
            "intake_evaluation": values.get("intake_evaluation"),
            "is_p0_emergency": bool(values.get("is_p0_emergency")),
            "escalation_level": int(values.get("escalation_level") or 0),
            "unique_reporter_count": int(values.get("unique_reporter_count") or 0),
            "priority_score": float(values.get("priority_score") or 0.0),
            "triage_output": values.get("triage_output"),
            "modality_conflicts": values.get("modality_conflicts") or [],
            "routing_decision": values.get("routing_decision"),
            "dispatch_result": values.get("dispatch_result"),
            "audit_log": values.get("audit_log") or [],
        }

    def submit_grievance(self, req: IntakeRequest) -> dict[str, Any]:
        thread_id = req.thread_id or f"THR-{uuid.uuid4().hex[:12].upper()}"
        initial_state = {
            "thread_id": thread_id,
            "turn": 0,
            "raw_payload": req.payload.model_dump(),
            "clarify_retries": 0,
            "json_retries": 0,
            "human_verified": False,
            "conversation_history": [],
            "noted_points": [],
            "audit_log": [],
        }
        self.graph.invoke(
            initial_state,
            config=self._config(
                thread_id,
                run_name="jansahayak.intake",
                tags=["intake", req.payload.channel],
                metadata={"channel": req.payload.channel},
            ),
        )
        return self._inspect_thread(thread_id, persist=True)

    def resume_clarification(self, thread_id: str, req: ClarifyResumeRequest) -> dict[str, Any]:
        info = self._inspect_thread(thread_id, persist=False)
        pending = info.get("pending_interrupt") or {}
        if pending.get("interrupt_type") != "ACTIVE_CLARIFICATION":
            raise ValueError(f"Thread {thread_id} is not awaiting ACTIVE_CLARIFICATION (status={info['status']})")
        self.graph.invoke(
            Command(resume=req.reply.model_dump()),
            config=self._config(
                thread_id,
                run_name="jansahayak.clarify_resume",
                tags=["clarify_resume"],
            ),
        )
        return self._inspect_thread(thread_id, persist=True)

    def resume_manual_triage(self, thread_id: str, req: ManualTriageResumeRequest) -> dict[str, Any]:
        info = self._inspect_thread(thread_id, persist=False)
        pending = info.get("pending_interrupt") or {}
        if pending.get("interrupt_type") != "HITL_TRIAGE":
            raise ValueError(f"Thread {thread_id} is not awaiting HITL_TRIAGE (status={info['status']})")
        self.graph.invoke(
            Command(resume={"operator_id": req.operator_id, "triage_json": req.triage_json, "notes": req.notes}),
            config=self._config(
                thread_id,
                run_name="jansahayak.hitl_triage_resume",
                tags=["hitl_triage"],
                metadata={"operator_id": req.operator_id},
            ),
        )
        return self._inspect_thread(thread_id, persist=True)

    def resume_operator_hitl(self, thread_id: str, req: OperatorHitlResumeRequest) -> dict[str, Any]:
        info = self._inspect_thread(thread_id, persist=False)
        pending = info.get("pending_interrupt") or {}
        if pending.get("interrupt_type") != "HITL_OPERATOR":
            raise ValueError(f"Thread {thread_id} is not awaiting HITL_OPERATOR (status={info['status']})")
        self.graph.invoke(
            Command(resume=req.model_dump()),
            config=self._config(
                thread_id,
                run_name="jansahayak.hitl_operator_resume",
                tags=["hitl_operator", req.action],
                metadata={"operator_id": req.operator_id, "action": req.action},
            ),
        )
        return self._inspect_thread(thread_id, persist=True)

    def get_thread_status(self, thread_id: str) -> dict[str, Any]:
        return self._inspect_thread(thread_id, persist=False)

    def list_hitl_queue(self) -> list[dict[str, Any]]:
        rows = self.repo.list_threads(interrupt_types=("HITL_TRIAGE", "HITL_OPERATOR"))
        items: list[dict[str, Any]] = []
        for row in rows:
            tid = str(row["thread_id"])
            info = self._inspect_thread(tid, persist=False)
            pending = info.get("pending_interrupt")
            if pending and pending.get("interrupt_type") in ("HITL_TRIAGE", "HITL_OPERATOR"):
                items.append(
                    {
                        "thread_id": tid,
                        "interrupt_type": pending["interrupt_type"],
                        "interrupt": pending,
                        "master_case_id": info.get("master_case_id"),
                    }
                )
        return items
