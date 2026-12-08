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
from jansahayak.nodes import (
    make_create_case_node,
    make_dispatch_analytics_node,
    make_fake_closure_node,
    make_fold_case_node,
    make_geo_semantic_radar_node,
    make_p0_fast_path_node,
    make_rules_engine_node,
    make_semantic_triage_node,
    route_geo_match,
    self_correction_node,
)
from jansahayak.nodes.fusion import extract_location_notes, format_issue_description
from jansahayak.observability import configure_langsmith
from jansahayak.rules.ontology import (
    detect_civic_signal,
    get_department_for_service,
    get_hazard_desk_mapping,
    get_service_policy,
)
from jansahayak.schemas.payload import (
    ClarifyResumeRequest,
    IntakeRequest,
    ManualTriageResumeRequest,
    OperatorHitlResumeRequest,
)
from jansahayak.privacy import mask_pii
from jansahayak.reports import submission_details, submission_report_id
from jansahayak.schemas.triage import TriageOutput
from jansahayak.storage.base import CaseRepository
from jansahayak.storage.factory import build_repository
from jansahayak.urgency import MAX_DAILY_URGENCY_INCREMENT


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
            self.repo.record_intake_metrics(values, itype)
            self.repo.upsert_thread(
                thread_id=thread_id,
                status=status,
                interrupt_type=itype,
                master_case_id=values.get("master_case_id"),
            )

        secondary_reviews = []
        for child in values.get("additional_outcomes") or []:
            if child.get("pending_interrupt"):
                secondary_reviews.append(self._inspect_thread(child["thread_id"], persist=False))
        dispatches: list[dict[str, Any]] = []
        if values.get("dispatch_result"):
            dispatches.append(
                {
                    "master_case_id": values.get("master_case_id"),
                    "case_action": values.get("case_action"),
                    "is_p0_emergency": bool(values.get("is_p0_emergency")),
                    "escalation_level": int(values.get("escalation_level") or 0),
                    "unique_reporter_count": int(values.get("unique_reporter_count") or 0),
                    "priority_score": float(values.get("priority_score") or 0.0),
                    "triage_output": values.get("triage_output"),
                    "routing_decision": values.get("routing_decision"),
                    "dispatch_result": values.get("dispatch_result"),
                }
            )
            for extra in [*(values.get("additional_outcomes") or []), *secondary_reviews]:
                if isinstance(extra, dict) and extra.get("dispatch_result"):
                    dispatches.append(extra)

        return {
            "thread_id": thread_id,
            "status": status,
            "pending_interrupt": pending_interrupt,
            "redirect_card": values.get("redirect_card"),
            "master_case_id": values.get("master_case_id"),
            "case_action": values.get("case_action"),
            "noted_points": values.get("noted_points") or [],
            "conversation_history": values.get("conversation_history") or [],
            "intake_evaluation": values.get("intake_evaluation"),
            "is_p0_emergency": bool(values.get("is_p0_emergency")),
            "emergency_warning": float(values.get("hazard_score") or 0.0) >= self.settings.hazard_p0_threshold,
            "escalation_level": int(values.get("escalation_level") or 0),
            "unique_reporter_count": int(values.get("unique_reporter_count") or 0),
            "priority_score": float(values.get("priority_score") or 0.0),
            "triage_output": values.get("triage_output"),
            "modality_conflicts": values.get("modality_conflicts") or [],
            "routing_decision": values.get("routing_decision"),
            "dispatch_result": values.get("dispatch_result"),
            "dispatches": dispatches,
            "parent_thread_id": values.get("parent_thread_id"),
            "pending_secondary_reviews": [i["thread_id"] for i in secondary_reviews if i.get("pending_interrupt")],
            "audit_log": values.get("audit_log") or [],
        }

    @staticmethod
    def _apply_node_update(state: dict[str, Any], update: dict[str, Any]) -> None:
        audit = update.pop("audit_log", None)
        state.update(update)
        if audit:
            state.setdefault("audit_log", []).extend(audit)

    def _build_secondary_triage_fallback(
        self,
        issue_item: dict[str, Any],
        desc: str,
        focused_desc: str,
        ward_or_gp: Any,
        hazard_score: float,
    ) -> dict[str, Any]:
        sig = detect_civic_signal(desc)
        svc = str(issue_item.get("service_hint") or (sig["service"] if sig else "general_civic_complaint"))
        dept = str(issue_item.get("department_hint") or get_department_for_service(svc))
        try:
            pol = get_service_policy(dept, svc)
        except ValueError:
            pol = get_service_policy("General Municipal Grievance", "general_civic_complaint")
        fallback = TriageOutput(
            service=pol.service,
            department=pol.department,
            urgency="P3", urgency_score=1,
            daily_urgency_escalation=hazard_score >= 0.45,
            daily_urgency_increment=MAX_DAILY_URGENCY_INCREMENT if hazard_score >= 0.45 else 0.0,
            escalation_reason=None,
            sla_hours=pol.default_sla_hours,
            confidence=0.65,
            jurisdiction_clear=True,
            ward_or_gp=str(ward_or_gp) if ward_or_gp else None,
            issue_summary=focused_desc[:490] if len(focused_desc) >= 5 else f"{pol.service}: {focused_desc}",
            rationale="Classified from separated multi-issue citizen complaint details.",
        )
        from jansahayak.rules.severity import ground_triage
        return ground_triage(fallback.model_dump(), {"canonical": {"merged_description": focused_desc}})

    def _dispatch_single_secondary_issue(
        self,
        thread_id: str,
        values: dict[str, Any],
        issue_item: dict[str, Any],
        seen_keys: set[tuple[str, str]],
    ) -> dict[str, Any] | None:
        base_canon = dict(values.get("canonical") or {})
        desc = str(issue_item.get("description") or issue_item.get("title") or "").strip()
        if not desc:
            return None

        ward = base_canon.get("ward_or_gp")
        landmark = base_canon.get("landmark")
        focused_desc = format_issue_description(
            issue_item,
            ward_or_gp=ward,
            landmark=landmark,
            extra_notes=extract_location_notes(list(values.get("conversation_history") or [])),
        )

        sec_sig = detect_civic_signal(desc)
        citizen_words = " ".join(str(m.get("text", "")) for m in values.get("conversation_history") or [] if m.get("role") == "citizen")
        sec_hazard = float(sec_sig["hazard_score"]) if sec_sig and any(k in citizen_words.lower() for k in sec_sig["keywords"]) else 0.0
        sec_hazard_cat = sec_sig.get("hazard_category") if sec_sig else None

        sec_canon = dict(base_canon)
        sec_canon["merged_description"] = focused_desc
        sec_canon["primary_issue_hint"] = issue_item.get("service_hint") or issue_item.get("title")
        sec_canon["modality_conflicts"] = []
        sec_canon["hazard_score"] = round(sec_hazard, 4)
        sec_canon["hazard_category"] = sec_hazard_cat

        sec_state: dict[str, Any] = {
            "thread_id": thread_id,
            "guardrail_flags": values.get("guardrail_flags") or [],
            "citizen_hash": values.get("citizen_hash"),
            "channel": values.get("channel") or "web",
            "canonical": sec_canon,
            "raw_payload": values.get("raw_payload") or {},
            "delta_payload": values.get("delta_payload"),
            "conversation_history": [{"role":"citizen", "text": focused_desc}],
            "audio_result": values.get("audio_result"),
            "vision_result": values.get("vision_result"),
            "hazard_score": sec_hazard,
            "hazard_category": sec_hazard_cat,
            "modality_conflicts": [],
            "noted_points": [
                p
                for p in (str(issue_item.get("title") or "").strip(), desc)
                if p
            ],
            "intake_evaluation": values.get("intake_evaluation"),
            "human_verified": False,
            "json_retries": 0,
            "triage_error": None,
            "escalation_level": 0,
            "unique_reporter_count": 1,
            "priority_score": 1.0,
            "audit_log": [],
        }

        rules_node = make_rules_engine_node(self.repo)
        dispatch_node = make_dispatch_analytics_node(self.repo)

        if sec_hazard >= self.settings.hazard_p0_threshold and sec_canon.get("location") is not None and "instruction_filtered" not in sec_state["guardrail_flags"]:
            mapping = get_hazard_desk_mapping(sec_hazard_cat)
            key = (mapping.department, mapping.service)
            if key in seen_keys:
                return None
            seen_keys.add(key)
            self._apply_node_update(sec_state, make_p0_fast_path_node(self.settings, self.repo)(sec_state))
            self._apply_node_update(sec_state, rules_node(sec_state))
            self._apply_node_update(sec_state, dispatch_node(sec_state))
        else:
            triage_node = make_semantic_triage_node(self.adapters)
            for _ in range(self.settings.max_json_retries + 1):
                self._apply_node_update(sec_state, triage_node(sec_state))
                if sec_state.get("triage_output") is not None:
                    break
                self._apply_node_update(sec_state, self_correction_node(sec_state))

            if sec_state.get("triage_output") is None:
                sec_state["triage_output"] = self._build_secondary_triage_fallback(
                    issue_item=issue_item,
                    desc=desc,
                    focused_desc=focused_desc,
                    ward_or_gp=ward,
                    hazard_score=sec_hazard,
                )

            triage = sec_state["triage_output"]
            key = (str(triage.get("department") or ""), str(triage.get("service") or ""))
            if key in seen_keys:
                return None
            seen_keys.add(key)

            from jansahayak.nodes.dispatch import make_confidence_gate_router
            if make_confidence_gate_router(self.settings)(sec_state) == "hitl_operator":
                import hashlib
                child = thread_id + "-" + hashlib.sha256("|".join(key).encode()).hexdigest()[:12]
                sec_state["thread_id"] = child
                sec_state["parent_thread_id"] = thread_id
                cfg = self._config(child)
                if not self.graph.get_state(cfg).values:
                    self.graph.update_state(cfg, sec_state, as_node="triage_ready")
                    self.graph.invoke(None, config=cfg)
                return self._inspect_thread(child)
            self._apply_node_update(sec_state, make_geo_semantic_radar_node(self.settings, self.adapters, self.repo)(sec_state))
            geo_action = route_geo_match(sec_state)
            if geo_action == "fold_case":
                self._apply_node_update(sec_state, make_fold_case_node(self.settings, self.repo)(sec_state))
            elif geo_action == "fake_closure":
                self._apply_node_update(sec_state, make_fake_closure_node(self.settings, self.repo)(sec_state))
            else:
                self._apply_node_update(sec_state, make_create_case_node(self.repo)(sec_state))

            self._apply_node_update(sec_state, rules_node(sec_state))
            self._apply_node_update(sec_state, dispatch_node(sec_state))

        return {
            "master_case_id": sec_state.get("master_case_id"),
            "case_action": sec_state.get("case_action"),
            "is_p0_emergency": bool(sec_state.get("is_p0_emergency")),
            "escalation_level": int(sec_state.get("escalation_level") or 0),
            "unique_reporter_count": int(sec_state.get("unique_reporter_count") or 1),
            "priority_score": float(sec_state.get("priority_score") or 1.0),
            "triage_output": sec_state.get("triage_output"),
            "routing_decision": sec_state.get("routing_decision"),
            "dispatch_result": sec_state.get("dispatch_result"),
            "issue_title": issue_item.get("title"),
            "issue_description": focused_desc,
        }

    def _dispatch_remaining_issues(self, thread_id: str) -> bool:
        cfg = self._config(thread_id)
        snapshot = self.graph.get_state(cfg)
        values = dict(snapshot.values or {})
        pending = list(values.get("pending_multi_issues") or [])
        existing_additional = list(values.get("additional_outcomes") or [])
        if len(pending) <= 1 or existing_additional:
            return False

        primary_routing = values.get("routing_decision") or {}
        primary_triage = values.get("triage_output") or {}
        seen_keys: set[tuple[str, str]] = {
            (
                str(primary_routing.get("department") or primary_triage.get("department") or ""),
                str(primary_routing.get("service") or primary_triage.get("service") or ""),
            )
        }

        dispatched: list[dict[str, Any]] = []
        for issue_item in pending[1:]:
            if not isinstance(issue_item, dict):
                continue
            outcome = self._dispatch_single_secondary_issue(
                thread_id=thread_id,
                values=values,
                issue_item=issue_item,
                seen_keys=seen_keys,
            )
            if outcome:
                dispatched.append(outcome)

        if not dispatched:
            return False

        self.graph.update_state(cfg, {"additional_outcomes": dispatched})
        return True

    def _finalize_after_invoke(self, thread_id: str) -> dict[str, Any]:
        info = self._inspect_thread(thread_id, persist=True)
        if info.get("status") == "TICKETED" and self._dispatch_remaining_issues(thread_id):
            return self._inspect_thread(thread_id, persist=True)
        return info

    def submit_grievance(self, req: IntakeRequest) -> dict[str, Any]:
        thread_id = req.thread_id or f"THR-{uuid.uuid4().hex[:12].upper()}"
        from jansahayak.privacy import compute_citizen_hash
        from jansahayak.guardrails import clean_input
        payload = req.payload.model_dump()
        citizen_hash = compute_citizen_hash(payload.pop("citizen_id"), self.settings.citizen_hmac_secret)
        flags, count = [], 0
        for field in ("text", "ward_or_gp", "landmark"):
            if payload.get(field):
                payload[field], flagged, n = clean_input(payload[field])
                count += n
                if flagged and not flags:
                    flags.append("instruction_filtered")
        initial_state = {
            "citizen_hash": citizen_hash, "redactions": count, "guardrail_flags": flags,
            "thread_id": thread_id,
            "turn": 0,
            "raw_payload": payload,
            "clarify_retries": 0,
            "json_retries": 0,
            "human_verified": False,
            "conversation_history": [],
            "noted_points": [],
            "pending_multi_issues": [],
            "additional_outcomes": [],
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
        return self._finalize_after_invoke(thread_id)

    def resume_clarification(self, thread_id: str, req: ClarifyResumeRequest) -> dict[str, Any]:
        info = self._inspect_thread(thread_id, persist=False)
        pending = info.get("pending_interrupt") or {}
        if pending.get("interrupt_type") != "ACTIVE_CLARIFICATION":
            raise ValueError(f"Thread {thread_id} is not awaiting ACTIVE_CLARIFICATION (status={info['status']})")
        from jansahayak.guardrails import clean_input
        reply = req.reply.model_dump()
        flagged, count = False, 0
        for field in ("text", "conflict_explanation", "ward_or_gp", "landmark"):
            if reply.get(field):
                reply[field], detected, n = clean_input(reply[field])
                count += n
                flagged |= detected
        reply["_filtered"] = flagged
        reply["_masked"] = count
        self.graph.invoke(
            Command(resume=reply),
            config=self._config(
                thread_id,
                run_name="jansahayak.clarify_resume",
                tags=["clarify_resume"],
            ),
        )
        return self._finalize_after_invoke(thread_id)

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

            ),
        )
        return self._finalize_after_invoke(thread_id)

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
                metadata={"action": req.action},
            ),
        )
        return self._finalize_after_invoke(thread_id)

    def get_thread_status(self, thread_id: str) -> dict[str, Any]:
        return self._inspect_thread(thread_id, persist=False)

    def get_case_reports(self, case_id: str) -> list[dict[str, Any]] | None:
        reports = self.repo.list_case_reports(case_id)
        if not reports:
            return reports
        legacy = {
            r["report_id"]: r for r in reports
            if r["report_id"] and not any((r["details"] or {}).get(field) for field in
                                          ("description", "citizen_text", "transcript", "media_description"))
        }
        if not legacy:
            return reports
        # A retained checkpoint can recover the original intake. Verify the stable
        # submission ID before attaching any citizen text to a historical row.
        for thread_id in self.repo.case_dispatch_threads(case_id):
            state = self.graph.get_state(self._config(thread_id)).values or {}
            for outcome in [state, *(state.get("additional_outcomes") or [])]:
                if outcome.get("master_case_id") != case_id:
                    continue
                triage = outcome.get("triage_output") or {}
                key = submission_report_id(state, str(triage.get("issue_summary") or ""))
                receipt_id = (outcome.get("dispatch_result") or {}).get("dispatch_id")
                report = legacy.pop(key, None) or legacy.pop(receipt_id, None)
                if report:
                    canonical = dict(state.get("canonical") or {})
                    if outcome is not state:
                        canonical["merged_description"] = outcome.get("issue_description")
                    snapshot = submission_details({**state, **outcome, "canonical": canonical})
                    summary = mask_pii(str(triage["issue_summary"]))[0] if triage.get("issue_summary") else report["summary"]
                    details = {**(report["details"] or {}), **snapshot}
                    if summary != report["summary"] or details != report["details"]:
                        self.repo.save_recovered_report(case_id, report["report_id"], summary, snapshot)
                        report.update(summary=summary, details=details)
            if not legacy:
                break
        return reports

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
