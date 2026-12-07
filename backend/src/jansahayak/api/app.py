"""FastAPI HTTP service exposing User Portal & Official's Portal integration endpoints."""

from __future__ import annotations

import shutil
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from pydantic import ValidationError

from jansahayak.schemas.payload import (
    AudioInput,
    CaseStatusUpdateRequest,
    ClarifyResumeRequest,
    GeoLocation,
    IntakeRequest,
    ManualTriageResumeRequest,
    OperatorHitlResumeRequest,
    RawPayload,
    VisionInput,
)
from jansahayak.service import JanSahayakService


def _save_upload(upload_dir: Path, thread_id: str, upload: UploadFile) -> Path:
    target_dir = upload_dir / thread_id
    target_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(upload.filename or f"media_{uuid.uuid4().hex[:8]}").name
    dest = target_dir / f"{uuid.uuid4().hex[:6]}_{safe_name}"
    with dest.open("wb") as out:
        shutil.copyfileobj(upload.file, out)
    return dest


def create_app(service: JanSahayakService | None = None) -> FastAPI:
    svc = service or JanSahayakService()

    app = FastAPI(
        title="JanSahayak Civic Grievance Agent API",
        version="0.1.0",
        description="Multi-modal intake, P0 fast-path, semantic triage, geo-semantic radar, HITL interrupts, and deterministic dispatch.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/", include_in_schema=False)
    def root() -> RedirectResponse:
        return RedirectResponse(url="/docs")

    @app.get("/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "llm_provider": svc.settings.llm_provider,
            "embedding_provider": svc.settings.embedding_provider,
            "audio_provider": svc.settings.audio_provider,
            "db_backend": svc.settings.db_backend,
            "langsmith_enabled": svc.langsmith_enabled,
            "langsmith_project": svc.settings.langsmith_project,
        }

    # --- User Portal Endpoints ---

    @app.post("/api/v1/citizen/grievances")
    def submit_grievance(req: IntakeRequest) -> dict:
        return svc.submit_grievance(req)

    @app.post("/api/v1/citizen/grievances/upload")
    def submit_grievance_multipart(
        citizen_id: Annotated[str, Form(...)],
        channel: Annotated[str, Form()] = "user_portal",
        text: Annotated[str | None, Form()] = None,
        lat: Annotated[float | None, Form()] = None,
        lon: Annotated[float | None, Form()] = None,
        ward_or_gp: Annotated[str | None, Form()] = None,
        landmark: Annotated[str | None, Form()] = None,
        language_hint: Annotated[str | None, Form()] = None,
        audio_file: Annotated[UploadFile | None, File()] = None,
        media_files: Annotated[list[UploadFile] | None, File()] = None,
    ) -> dict:
        """Multipart file-upload intake endpoint for User Portal audio, photo, and video files."""
        thread_id = f"THR-{uuid.uuid4().hex[:12].upper()}"
        upload_root = Path(svc.settings.upload_dir)

        audio_input: AudioInput | None = None
        if audio_file is not None:
            saved_audio = _save_upload(upload_root, thread_id, audio_file)
            audio_input = AudioInput(
                file_path=str(saved_audio),
                mime_type=audio_file.content_type or "audio/wav",
            )

        vision_inputs: list[VisionInput] = []
        for mf in media_files or []:
            saved_media = _save_upload(upload_root, thread_id, mf)
            ctype = (mf.content_type or "").lower()
            is_video = ctype.startswith("video/") or saved_media.suffix.lower() in {".mp4", ".mov", ".avi", ".mkv", ".webm"}
            vision_inputs.append(
                VisionInput(
                    file_path=str(saved_media),
                    media_type="video" if is_video else "photo",
                )
            )

        loc = GeoLocation(lat=lat, lon=lon, source="device_gps") if (lat is not None and lon is not None) else None
        payload = RawPayload(
            citizen_id=citizen_id,
            channel=channel,  # type: ignore[arg-type]
            text=text,
            audio=audio_input,
            vision=vision_inputs,
            location=loc,
            ward_or_gp=ward_or_gp,
            landmark=landmark,
            language_hint=language_hint,
        )
        return svc.submit_grievance(IntakeRequest(thread_id=thread_id, payload=payload))

    @app.post("/api/v1/citizen/grievances/{thread_id}/clarify")
    def clarify_grievance(thread_id: str, req: ClarifyResumeRequest) -> dict:
        try:
            return svc.resume_clarification(thread_id, req)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.get("/api/v1/citizen/grievances/{thread_id}")
    def get_grievance_status(thread_id: str) -> dict:
        info = svc.get_thread_status(thread_id)
        if info["status"] == "UNKNOWN" and not info["audit_log"]:
            raise HTTPException(status_code=404, detail=f"Thread {thread_id} not found")
        return info

    # --- Official's Portal Endpoints ---

    @app.get("/api/v1/official/hitl/queue")
    def get_hitl_queue() -> dict:
        items = svc.list_hitl_queue()
        return {"count": len(items), "items": items}

    @app.post("/api/v1/official/hitl/{thread_id}/triage")
    def submit_manual_triage(thread_id: str, req: ManualTriageResumeRequest) -> dict:
        try:
            return svc.resume_manual_triage(thread_id, req)
        except (ValueError, ValidationError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/v1/official/hitl/{thread_id}/resolve")
    def resolve_operator_hitl(thread_id: str, req: OperatorHitlResumeRequest) -> dict:
        try:
            return svc.resume_operator_hitl(thread_id, req)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.get("/api/v1/official/cases")
    def list_cases(
        limit: int = 100,
        department: str | None = None,
        status: str | None = None,
        simulate_days: int = 0,
    ) -> dict:
        as_of = datetime.now(timezone.utc) + timedelta(days=simulate_days) if simulate_days > 0 else None
        cases = svc.repo.list_cases(
            limit=max(limit, 500) if (department or status) else limit,
            as_of=as_of,
        )
        if department:
            cases = [c for c in cases if str(c.get("department", "")).lower() == department.strip().lower()]
        if status:
            cases = [c for c in cases if str(c.get("status", "")).upper() == status.strip().upper()]
        if department or status:
            cases = cases[:limit]
            for idx, item in enumerate(cases):
                item["rank"] = idx + 1
        p0s = svc.repo.list_p0_incidents(limit=limit)
        return {"cases": cases, "p0_incidents": p0s}

    @app.get("/api/v1/official/cases/{case_id}")
    def get_case(case_id: str, simulate_days: int = 0) -> dict:
        as_of = datetime.now(timezone.utc) + timedelta(days=simulate_days) if simulate_days > 0 else None
        case = svc.repo.get_case(case_id, as_of=as_of)
        if not case:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        return case

    @app.post("/api/v1/official/cases/{case_id}/status")
    def update_case_status(case_id: str, req: CaseStatusUpdateRequest) -> dict:
        updated = svc.repo.update_case_status(
            case_id=case_id,
            status=req.status,
            operator_id=req.operator_id,
            notes=req.resolution_notes,
        )
        if not updated:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        return updated

    @app.get("/api/v1/official/audit-feed")
    def get_audit_feed(limit: int = 100) -> dict:
        return {
            "dm_audit_feed": svc.repo.list_dm_audit_feed(limit=limit),
            "triage_corrections": svc.repo.list_triage_corrections(limit=limit),
            "audit_ledger": svc.repo.list_audit_ledger(limit=limit),
        }

    @app.get("/api/v1/official/dashboard")
    def get_dashboard() -> dict:
        return svc.repo.get_dashboard_stats()

    return app


def get_app() -> FastAPI:
    return create_app()
