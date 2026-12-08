"""FastAPI HTTP service exposing User Portal & Official's Portal integration endpoints."""

from __future__ import annotations

import hmac
from fastapi import Request
from fastapi.responses import JSONResponse
from jansahayak.privacy import compute_citizen_hash, mask_pii
from jansahayak.guardrails import clean_input, safe_reply
from jansahayak.api.uploads import save_upload, validate_json_media
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from pydantic import ValidationError

from jansahayak.schemas.payload import (
    AgentAuditRequest,
    AudioInput,
    CaseStatusUpdateRequest,
    ClarifyResumeRequest,
    DeltaPayload,
    GeoLocation,
    IntakeRequest,
    ManualTriageResumeRequest,
    OfficialFollowupRequest,
    OfficialNoteRequest,
    OperatorHitlResumeRequest,
    RawPayload,
    ResolutionFeedbackRequest,
    ReportClosureRequest,
    VisionInput,
)
from jansahayak.rules.ontology import get_hazard_desk_mapping
from jansahayak.service import JanSahayakService
from jansahayak.storage.base import CaseGroup, PendingCaseReportsError


def _parse_vision_uploads(
    upload_root: Path, bucket_id: str, media_files: list[UploadFile] | None
) -> list[VisionInput]:
    """Save uploaded images, videos, or documents and classify their media_type cleanly."""
    if len(media_files or []) > 8:
        raise HTTPException(413, "Up to eight attachments per report")
    vision_inputs: list[VisionInput] = []
    for mf in media_files or []:
        ctype = (mf.content_type or "").lower()
        mtype = "photo" if ctype.startswith("image/") else "video" if ctype.startswith("video/") else "document"
        saved_media, loc = save_upload(upload_root, bucket_id, mf, mtype)
        vision_inputs.append(
            VisionInput(
                file_path=str(saved_media),
                media_type=mtype,  # type: ignore[arg-type]
                filename=clean_input(Path(mf.filename or saved_media.name).name)[0],
                exif_location=loc,
                mime_type="image/jpeg" if mtype == "photo" else mf.content_type,
            )
        )
    return vision_inputs


def _generate_resolution_report_task(
    svc: JanSahayakService,
    case_id: str,
    operator_id: str,
    resolution_notes: str,
) -> None:
    """Background task generating the localized resolution report after immediate status closure."""
    case = svc.repo.get_case(case_id)
    if not case:
        return
    if svc.adapters.intake_chat is not None:
        reports = svc.adapters.intake_chat.craft_resolution_report(
            case_data=case,
            resolution_notes=resolution_notes,
            operator_id=operator_id,
        )
    else:
        dept = str(case.get("department") or "Municipal Department")
        summary = str(case.get("issue_summary") or "Civic grievance")
        reports = {
            "report_en": (
                f"Complaint {case_id} ({dept}) regarding '{summary}' has been resolved. "
                f"Official resolution summary: {resolution_notes}"
            ),
            "report_hi": (
                f"शिकायत {case_id} ({dept}) का निस्तारण कर दिया गया है। "
                f"अधिकारी समाधान विवरण: {resolution_notes}"
            ),
        }
    svc.repo.save_resolution_report(
        case_id=case_id,
        operator_id=operator_id,
        resolution_notes=resolution_notes,
        report_en=safe_reply(reports["report_en"], "The officer recorded a resolution."),
        report_hi=safe_reply(reports["report_hi"], "अधिकारी ने समाधान दर्ज किया है।"),
    )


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

    def throttle(citizen_id):
        key = compute_citizen_hash(citizen_id, svc.settings.citizen_hmac_secret)
        if not svc.repo.reserve_intake(key, svc.settings.submissions_per_hour):
            raise HTTPException(429, "Hourly complaint limit reached", headers={"Retry-After": "3600"})

    def require_owner(case_id, citizen_id):
        key = compute_citizen_hash(citizen_id or "", svc.settings.citizen_hmac_secret)
        if not citizen_id or not svc.repo.case_has_citizen(case_id, key):
            raise HTTPException(403, "This complaint is outside your account")
        return key

    @app.middleware("http")
    async def service_boundary(request: Request, call_next):
        path = request.url.path
        if path.startswith("/api/v1/"):
            token = svc.settings.backend_service_token
            if not token or not hmac.compare_digest(request.headers.get("authorization", "").encode(), ("Bearer " + token).encode()):
                return JSONResponse({"detail": "Backend service credential required"}, 401)
        if path.startswith("/api/v1/official/"):
            role = request.headers.get("x-portal-role", "")
            dept = request.headers.get("x-portal-department", "")
            segments = path.split("/")
            if role == "CITIZEN_SERVICE":
                if not (len(segments) >= 6 and segments[4] == "cases" and
                        ((len(segments) == 6 and request.method == "GET") or segments[6:] == ["agent-audit"])):
                    return JSONResponse({"detail": "Officer session required"}, 403)
                identity = request.headers.get("x-citizen-id", "")
                key = compute_citizen_hash(identity, svc.settings.citizen_hmac_secret)
                if not identity or not svc.repo.case_has_citizen(segments[5], key):
                    return JSONResponse({"detail": "Complaint outside your account"}, 403)
            elif role not in {"DM", "ADMIN", "DEPARTMENT_OFFICER"}:
                return JSONResponse({"detail": "Officer session required"}, 403)
            if role == "DEPARTMENT_OFFICER":
                if not dept:
                    return JSONResponse({"detail": "Assigned desk required"}, 403)
                if segments[4] == "cases" and len(segments) >= 6:
                    case = svc.repo.get_case(segments[5])
                    if not case or case["department"] != dept:
                        return JSONResponse({"detail": "Outside officer desk"}, 403)
                elif segments[4:] == ["cases"]:
                    if request.query_params.get("department") != dept or not dept:
                        return JSONResponse({"detail": "Select your assigned desk"}, 403)
                elif segments[4] == "incidents" and len(segments) == 7:
                    if not svc.repo.can_review_incident(segments[5], dept):
                        return JSONResponse({"detail": "Outside officer desk"}, 403)
                elif segments[4] == "hitl" and len(segments) >= 6 and segments[5:] != ["queue"]:
                    info = svc.get_thread_status(segments[5])
                    if (info.get("triage_output") or {}).get("department") != dept:
                        return JSONResponse({"detail": "Outside officer desk"}, 403)
                elif segments[4:] not in (["dashboard"], ["hitl","queue"]):
                    return JSONResponse({"detail": "Nodal desk required"}, 403)
            if request.method == "POST" and request.headers.get("content-type", "").startswith("application/json"):
                try:
                    data = await request.json()
                except ValueError:
                    data = {}
                if isinstance(data, dict) and data.get("actor_role", role) != role:
                    return JSONResponse({"detail": "Role differs from authenticated session"}, 403)
        return await call_next(request)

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
        if req.thread_id and svc.get_thread_status(req.thread_id)["status"] != "UNKNOWN":
            raise HTTPException(409, "Thread already exists")
        validate_json_media(req.payload)
        throttle(req.payload.citizen_id)
        return svc.submit_grievance(req)

    @app.post("/api/v1/citizen/grievances/upload")
    def submit_grievance_multipart(
        citizen_id: Annotated[str, Form(...)],
        location_source: Annotated[str | None, Form()] = None,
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
        throttle(citizen_id)
        thread_id = f"THR-{uuid.uuid4().hex[:12].upper()}"
        upload_root = Path(svc.settings.upload_dir)

        audio_input: AudioInput | None = None
        if audio_file is not None:
            saved_audio, _ = save_upload(upload_root, thread_id, audio_file, "audio")
            audio_input = AudioInput(
                file_path=str(saved_audio),
                mime_type=audio_file.content_type or "audio/wav",
            )

        vision_inputs = _parse_vision_uploads(upload_root, thread_id, media_files)

        loc = GeoLocation(lat=lat, lon=lon, source="device_gps") if (lat is not None and lon is not None) else None
        payload = RawPayload(
            citizen_id=citizen_id,
            metadata={"location_source": location_source},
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
        validate_json_media(req.reply)
        try:
            return svc.resume_clarification(thread_id, req)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/api/v1/citizen/grievances/{thread_id}/clarify/upload")
    def clarify_grievance_multipart(
        thread_id: str,
        text: Annotated[str | None, Form()] = None,
        lat: Annotated[float | None, Form()] = None,
        lon: Annotated[float | None, Form()] = None,
        ward_or_gp: Annotated[str | None, Form()] = None,
        landmark: Annotated[str | None, Form()] = None,
        conflict_explanation: Annotated[str | None, Form()] = None,
        language_hint: Annotated[str | None, Form()] = None,
        audio_file: Annotated[UploadFile | None, File()] = None,
        media_files: Annotated[list[UploadFile] | None, File()] = None,
    ) -> dict:
        """Multipart clarify/conversation-turn endpoint supporting photos, videos, documents, and voice notes."""
        upload_root = Path(svc.settings.upload_dir)
        audio_input: AudioInput | None = None
        if audio_file is not None:
            saved_audio, _ = save_upload(upload_root, thread_id, audio_file, "audio")
            audio_input = AudioInput(
                file_path=str(saved_audio),
                mime_type=audio_file.content_type or "audio/wav",
            )
        vision_inputs = _parse_vision_uploads(upload_root, thread_id, media_files)
        loc = GeoLocation(lat=lat, lon=lon, source="device_gps") if (lat is not None and lon is not None) else None
        delta = DeltaPayload(
            text=text,
            audio=audio_input,
            vision=vision_inputs,
            location=loc,
            ward_or_gp=ward_or_gp,
            landmark=landmark,
            conflict_explanation=conflict_explanation,
        )
        try:
            return svc.resume_clarification(thread_id, ClarifyResumeRequest(reply=delta))
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/api/v1/citizen/cases/{case_id}/followup")
    def submit_case_followup(
        case_id: str,
        citizen_id: Annotated[str | None, Form()] = None,
        text: Annotated[str | None, Form()] = None,
        lat: Annotated[float | None, Form()] = None,
        lon: Annotated[float | None, Form()] = None,
        ward_or_gp: Annotated[str | None, Form()] = None,
        landmark: Annotated[str | None, Form()] = None,
        request_id: Annotated[str | None, Form()] = None,
        language_hint: Annotated[str | None, Form()] = None,
        audio_file: Annotated[UploadFile | None, File()] = None,
        media_files: Annotated[list[UploadFile] | None, File()] = None,
    ) -> dict:
        """Accept citizen details, photos, audio, or documents requested for an already-registered case."""
        require_owner(case_id, citizen_id)
        case = svc.repo.get_case(case_id)
        if not case:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")

        upload_root = Path(svc.settings.upload_dir)
        parts: list[str] = []
        attachments: list[dict] = []

        if text and text.strip():
            cleaned = svc.adapters.text.process(text.strip(), language_hint=language_hint).cleaned_text
            if cleaned:
                parts.append(cleaned)

        if audio_file is not None:
            saved_audio, _ = save_upload(upload_root, case_id, audio_file, "audio")
            audio_res = svc.adapters.audio.process(
                AudioInput(file_path=str(saved_audio), mime_type=audio_file.content_type or "audio/wav"),
                language_hint=language_hint,
            )
            if audio_res.transcript:
                parts.append(f"[Audio]: {audio_res.transcript}")
            attachments.append(
                {
                    "filename": clean_input(audio_file.filename or saved_audio.name)[0],
                    "media_type": "audio",
                    "file_path": str(saved_audio),
                    "caption": clean_input(audio_res.transcript)[0],
                }
            )

        vision_inputs = _parse_vision_uploads(upload_root, case_id, media_files)
        if vision_inputs:
            vision_res = svc.adapters.vision.process(vision_inputs)
            if vision_res.caption:
                parts.append(f"[Media]: {vision_res.caption}")
            for v in vision_inputs:
                attachments.append(
                    {
                        "filename": v.filename or (Path(v.file_path).name if v.file_path else "attachment"),
                        "media_type": v.media_type,
                        "mime_type": v.mime_type,
                        "file_path": v.file_path,
                        "caption": clean_input(vision_res.caption)[0],
                    }
                )

        if lat is not None and lon is not None:
            parts.append(f"[GPS: {lat:.5f}, {lon:.5f}]")
        if ward_or_gp and ward_or_gp.strip():
            parts.append(f"Area: {ward_or_gp.strip()}")
        if landmark and landmark.strip():
            parts.append(f"Landmark: {landmark.strip()}")

        combined_text = " | ".join(parts) if parts else "Citizen submitted follow-up confirmation."
        followup = svc.repo.fulfill_followup_request(
            case_id=case_id,
            citizen_text=clean_input(combined_text)[0],
            attachments=attachments,
            request_id=request_id,
        )
        updated_case = svc.repo.get_case(case_id)
        return {
            "status": "FULFILLED",
            "case_id": case_id,
            "followup": followup,
            "case": updated_case,
        }

    @app.post("/api/v1/citizen/cases/{case_id}/resolution-feedback")
    def submit_resolution_feedback(
        case_id: str,
        req: ResolutionFeedbackRequest,
    ) -> dict:
        """Record citizen satisfaction, deferred self-verification request, or complaint reopen after resolution."""
        owner_hash = require_owner(case_id, req.citizen_id)
        try:
            updated = svc.repo.record_citizen_resolution_feedback(
                case_id=case_id,
                decision=req.decision,
                comment=clean_input(req.comment)[0],
                citizen_hash=owner_hash,
            )
        except PendingCaseReportsError as exc:
            raise HTTPException(status_code=409, detail="LINKED_REPORTS_OPEN") from exc
        except PermissionError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not updated:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        verification = (updated.get("metadata") or {}).get("citizen_verification") or {}
        return {
            "status": updated["status"],
            "case_id": case_id,
            "decision": req.decision,
            "verification": verification,
            "case": updated,
        }

    @app.get("/api/v1/citizen/grievances/{thread_id}")
    def get_grievance_status(thread_id: str) -> dict:
        info = svc.get_thread_status(thread_id)
        if info["status"] == "UNKNOWN" and not info["audit_log"]:
            raise HTTPException(status_code=404, detail=f"Thread {thread_id} not found")
        return info

    # --- Official's Portal Endpoints ---

    @app.get("/api/v1/official/hitl/queue")
    def get_hitl_queue(request: Request) -> dict:
        items = svc.list_hitl_queue()
        if request.headers.get("x-portal-role") == "DEPARTMENT_OFFICER":
            items = [i for i in items if (i["interrupt"].get("triage_output") or {}).get("department") == request.headers.get("x-portal-department")]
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
        request: Request,
        limit: int = Query(20, ge=1, le=500),
        page: int = Query(1, ge=1),
        department: str | None = None,
        status: str | None = None,
        search: str | None = None,
        simulate_days: int = Query(0, ge=0, le=365),
        summary_only: bool = False,
        case_group: CaseGroup | None = None,
    ) -> dict:
        as_of = datetime.now(timezone.utc) + timedelta(days=simulate_days)
        result = svc.repo.list_case_page(page=page, limit=limit, department=department, status=status,
                                        search=search, as_of=as_of, summary_only=summary_only, case_group=case_group)
        result["p0_incidents"] = svc.repo.list_p0_incidents(limit=limit, department=department) if case_group != "resolved" else []
        return result

    @app.get("/api/v1/official/cases/{case_id}")
    def get_case(case_id: str, simulate_days: int = 0) -> dict:
        as_of = datetime.now(timezone.utc) + timedelta(days=simulate_days) if simulate_days > 0 else None
        case = svc.repo.get_case(case_id, as_of=as_of)
        if not case:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        if "followups" not in case:
            case["followups"] = svc.repo.list_case_followups(case_id)
        return case

    @app.get("/api/v1/official/cases/{case_id}/reports")
    def get_case_reports(case_id: str) -> dict:
        reports = svc.get_case_reports(case_id)
        if reports is None:
            raise HTTPException(status_code=404, detail="Case not found")
        return {"reports": reports}

    @app.post("/api/v1/official/cases/{case_id}/reports/{report_id}/review")
    def start_report_review(case_id: str, report_id: str, req: ReportClosureRequest) -> dict:
        try:
            found = svc.repo.update_report_review(case_id, report_id, req.operator_id, req.actor_role)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not found:
            raise HTTPException(status_code=404, detail="Linked complaint not found")
        return {"report_id": report_id, "reviewed": True}

    @app.post("/api/v1/official/cases/{case_id}/reports/{report_id}/close")
    def close_case_report(case_id: str, report_id: str, req: ReportClosureRequest) -> dict:
        try:
            found = svc.repo.close_case_report(case_id, report_id, req.operator_id, req.actor_role, req.resolution_notes)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not found:
            raise HTTPException(status_code=404, detail="Linked complaint not found")
        return {"report_id": report_id, "closed": True}

    @app.post("/api/v1/official/cases/{case_id}/status")
    def update_case_status(
        case_id: str,
        req: CaseStatusUpdateRequest,
        background_tasks: BackgroundTasks,
    ) -> dict:
        try:
            updated = svc.repo.update_case_status(
                case_id=case_id,
                status=req.status,
                operator_id=req.operator_id,
                notes=req.resolution_notes,
                actor_role=req.actor_role,
            )
        except PendingCaseReportsError as exc:
            raise HTTPException(status_code=409, detail="LINKED_REPORTS_OPEN") from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not updated:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        if req.status == "CLOSED":
            background_tasks.add_task(
                _generate_resolution_report_task,
                svc,
                case_id,
                req.operator_id,
                (req.resolution_notes or "").strip(),
            )
        return updated

    @app.post("/api/v1/official/cases/{case_id}/notes")
    def add_case_note(case_id: str, req: OfficialNoteRequest) -> dict:
        """Save an officer inspection/review note directly onto a case."""
        try:
            updated = svc.repo.add_officer_note(
                case_id=case_id,
                operator_id=req.operator_id,
                note=req.note.strip(),
                actor_role=req.actor_role,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not updated:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")
        return updated

    @app.post("/api/v1/official/cases/{case_id}/request-info")
    def request_citizen_followup(case_id: str, req: OfficialFollowupRequest) -> dict:
        """Official asks the agent to demand specific details or documents from the citizen."""
        case = svc.repo.get_case(case_id)
        if not case:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")

        demands = {"en": req.prompt.strip(), "hi": req.prompt.strip()}
        if req.let_agent_refine and svc.adapters.intake_chat is not None:
            demands = svc.adapters.intake_chat.craft_followup_demand(
                case_summary=str(case.get("issue_summary") or ""),
                raw_instruction=req.prompt.strip(),
                requested_items=req.requested_items,
            )

        created = svc.repo.create_followup_request(
            case_id=case_id,
            requested_by="official",
            operator_id=req.operator_id,
            prompt=demands["en"],
            prompt_hi=demands["hi"],
            requested_items=req.requested_items,
        )
        if str(case.get("status", "")).upper() == "OPEN":
            svc.repo.update_case_status(
                case_id=case_id,
                status="IN_PROGRESS",
                operator_id=req.operator_id,
                notes=f"Official requested citizen follow-up: {demands['en'][:120]}",
            )
        return {
            "request": created,
            "case": svc.repo.get_case(case_id),
        }

    @app.post("/api/v1/official/cases/{case_id}/agent-audit")
    def run_agent_case_audit(case_id: str, req: AgentAuditRequest | None = None) -> dict:
        """Let the agent evaluate if the registered case still needs missing citizen details or documents."""
        case = svc.repo.get_case(case_id)
        if not case:
            raise HTTPException(status_code=404, detail=f"Case {case_id} not found")

        existing_followups = list(case.get("followups") or [])
        if any(str(f.get("status", "")).upper() == "PENDING" for f in existing_followups):
            return {
                "needs_followup": False,
                "rationale": "A citizen follow-up request is already pending.",
                "created_request": None,
                "case": case,
            }

        if svc.adapters.intake_chat is None:
            return {
                "needs_followup": False,
                "rationale": "Conversational intake/audit adapter is not enabled.",
                "created_request": None,
                "case": case,
            }

        meta = case.get("metadata") or {}
        followup_att = sum(len(f.get("citizen_attachments") or []) for f in existing_followups)
        attachments_count = int(meta.get("attachments_count") or 0) + followup_att
        loc_text = str(case.get("ward_or_gp") or "")
        if case.get("lat") is not None and case.get("lon") is not None:
            loc_text = f"{loc_text} (GPS {case['lat']}, {case['lon']})".strip()

        audit = svc.adapters.intake_chat.audit_case_completeness(
            case_summary=str(case.get("issue_summary") or ""),
            location_text=loc_text,
            attachments_count=attachments_count,
            triage_output={
                "department": case.get("department"),
                "service": case.get("service"),
                "urgency": case.get("urgency"),
                "confidence": meta.get("confidence"),
                "jurisdiction_clear": meta.get("jurisdiction_clear"),
            },
            existing_followups=existing_followups,
        )
        if not audit.get("needs_followup"):
            return {
                "needs_followup": False,
                "rationale": audit.get("rationale"),
                "created_request": None,
                "case": case,
            }

        prompt_en = str(audit.get("prompt_en") or "").strip() or "Please share supporting details or a photo/document for your complaint."
        prompt_hi = str(audit.get("prompt_hi") or "").strip() or prompt_en
        created = svc.repo.create_followup_request(
            case_id=case_id,
            requested_by="agent",
            operator_id=(req.operator_id if req else "agent-auditor"),
            prompt=prompt_en,
            prompt_hi=prompt_hi,
            requested_items=list(audit.get("requested_items") or []),
        )
        return {
            "needs_followup": True,
            "rationale": audit.get("rationale"),
            "created_request": created,
            "case": svc.repo.get_case(case_id),
        }

    @app.get("/api/v1/official/audit-feed")
    def get_audit_feed(limit: int = 100) -> dict:
        return {
            "dm_audit_feed": svc.repo.list_dm_audit_feed(limit=limit),
            "triage_corrections": svc.repo.list_triage_corrections(limit=limit),
            "audit_ledger": svc.repo.list_audit_ledger(limit=limit),
        }

    @app.get("/api/v1/official/dashboard")
    def get_dashboard(request: Request) -> dict:
        dept = request.headers.get("x-portal-department") if request.headers.get("x-portal-role") == "DEPARTMENT_OFFICER" else None
        svc.repo.sweep_slas(dept)
        stats = svc.repo.get_dashboard_stats(dept)
        stats["responsible_ai"] = svc.repo.safeguard_stats(dept)
        return stats

    @app.post("/api/v1/official/incidents/{incident}/verify")
    def verify_visual(incident: str, request: Request, decision: str):
        if decision not in {"verified", "dismissed", "resolved"}:
            raise HTTPException(422, "Select verified, dismissed or resolved")
        if not svc.repo.visual_review(incident, decision, request.headers.get("x-portal-operator")):
            raise HTTPException(409, "Incident is already closed or still needs verification")
        return {"disposition": decision}

    return app


def get_app() -> FastAPI:
    return create_app()
