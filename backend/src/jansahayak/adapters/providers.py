"""Real AI provider implementations for Audio (Whisper), Vision (VLM), Text, Triage LLM, and Embeddings."""

from __future__ import annotations

import base64
import json
import tempfile
from pathlib import Path
from typing import Any

import httpx
from langsmith import traceable

from jansahayak.media import extract_exif_gps, extract_video_keyframe_b64
from jansahayak.observability import redact_raw_text_input
from jansahayak.privacy import clean_noise, detect_language, mask_pii
from jansahayak.rules.ontology import detect_civic_signal, ontology_prompt_reference
from jansahayak.schemas.payload import AudioInput, GeoLocation, VisionInput
from jansahayak.schemas.triage import AudioExtraction, TextExtraction, VisionExtraction


class CivicTextAdapter:
    """Real deterministic text normalizer: PII masking, script-based language detection, and cleanup."""

    @traceable(run_type="tool", name="civic_text_normalizer", process_inputs=redact_raw_text_input)
    def process(self, text: str, language_hint: str | None = None) -> TextExtraction:
        masked, count = mask_pii(text)
        cleaned = clean_noise(masked)
        lang = detect_language(cleaned, hint=language_hint)
        return TextExtraction(
            cleaned_text=cleaned,
            detected_language=lang,
            pii_redacted_count=count,
        )


def _finalize_audio_extraction(
    transcript: str,
    detected_lang: str | None,
    language_hint: str | None,
) -> AudioExtraction:
    """Shared post-ASR normalization, PII masking, language detection, and urgency scoring."""
    masked, _ = mask_pii(transcript)
    cleaned = clean_noise(masked)
    lang = detected_lang or detect_language(cleaned, hint=language_hint)
    signal = detect_civic_signal(cleaned)

    urgency_signal = 0.35
    if signal:
        urgency_signal = max(urgency_signal, float(signal["hazard_score"]))
    if any(w in cleaned.lower() for w in ("urgent", "emergency", "immediately", "danger", "bachao")):
        urgency_signal = max(urgency_signal, 0.85)

    return AudioExtraction(
        transcript=cleaned,
        detected_language=lang,
        intent="emergency_report" if urgency_signal >= 0.85 else "report_grievance",
        urgency_signal=round(urgency_signal, 3),
        extracted_issue=signal["service"] if signal else None,
    )


class WhisperAudioAdapter:
    """Real speech-to-text via HuggingFace Whisper pipeline, faster-whisper, or OpenAI Whisper API."""

    def __init__(
        self,
        provider: str = "whisper_hf",
        model: str = "openai/whisper-small",
        device: str = "cpu",
        openai_base_url: str = "",
        openai_api_key: str = "",
    ) -> None:
        self.provider = provider
        self.model = model
        self.device = device
        self.openai_base_url = openai_base_url.rstrip("/")
        self.openai_api_key = openai_api_key
        self._hf_pipe: Any = None
        self._fw_model: Any = None

    def _materialize_audio_path(self, audio: AudioInput) -> tuple[str, Path | None]:
        if audio.file_path:
            return audio.file_path, None
        if not audio.audio_b64:
            raise ValueError("AudioInput must include file_path or audio_b64")
        ext = ".wav"
        if "mp3" in audio.mime_type:
            ext = ".mp3"
        elif "ogg" in audio.mime_type:
            ext = ".ogg"
        elif "mp4" in audio.mime_type or "m4a" in audio.mime_type:
            ext = ".m4a"
        raw = base64.b64decode(audio.audio_b64)
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tf:
            tf.write(raw)
            tmp = Path(tf.name)
        return str(tmp), tmp

    def _transcribe(self, path: str, language_hint: str | None) -> tuple[str, str | None]:
        if self.provider == "faster_whisper":
            if self._fw_model is None:
                from faster_whisper import WhisperModel  # type: ignore[import-not-found]
                self._fw_model = WhisperModel(self.model, device=self.device, compute_type="int8")
            segments, info = self._fw_model.transcribe(path, language=language_hint)
            return " ".join(s.text.strip() for s in segments).strip(), getattr(info, "language", None)

        if self.provider == "openai_whisper_api":
            if not self.openai_base_url or not self.openai_api_key:
                raise RuntimeError("OPENAI_BASE_URL and OPENAI_API_KEY are required for openai_whisper_api")
            with open(path, "rb") as f:
                resp = httpx.post(
                    f"{self.openai_base_url}/audio/transcriptions",
                    headers={"Authorization": f"Bearer {self.openai_api_key}"},
                    data={"model": self.model},
                    files={"file": (Path(path).name, f)},
                    timeout=60.0,
                )
            resp.raise_for_status()
            data = resp.json()
            return str(data.get("text", "")).strip(), data.get("language")

        if self._hf_pipe is None:
            from transformers import pipeline
            self._hf_pipe = pipeline("automatic-speech-recognition", model=self.model, device=self.device)
        kwargs = {"generate_kwargs": {"language": language_hint}} if language_hint else {}
        out = self._hf_pipe(path, **kwargs)
        return str(out.get("text", "")).strip(), language_hint

    @traceable(run_type="tool", name="whisper_asr")
    def process(self, audio: AudioInput, language_hint: str | None = None) -> AudioExtraction:
        path, temp_file = self._materialize_audio_path(audio)
        try:
            transcript, detected_lang = self._transcribe(path, language_hint)
        finally:
            if temp_file and temp_file.exists():
                temp_file.unlink(missing_ok=True)
        return _finalize_audio_extraction(transcript, detected_lang, language_hint)


class BhashiniAudioAdapter:
    """Real Indian-language Speech-to-Text via Bhashini ULCA / Dhruva ASR Pipeline API."""

    def __init__(
        self,
        user_id: str = "",
        ulca_api_key: str = "",
        pipeline_id: str = "64392f96daac500b55c543cd",
        config_url: str = "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline",
        inference_url: str = "https://dhruva-api.bhashini.gov.in/services/inference/pipeline",
        inference_api_key: str = "",
        asr_service_id: str = "",
        default_language: str = "hi",
        sampling_rate: int = 16000,
        translate_to_en: bool = False,
    ) -> None:
        self.user_id = user_id
        self.ulca_api_key = ulca_api_key
        self.pipeline_id = pipeline_id
        self.config_url = config_url
        self.inference_url = inference_url
        self.inference_api_key = inference_api_key
        self.asr_service_id = asr_service_id
        self.default_language = default_language
        self.sampling_rate = sampling_rate
        self.translate_to_en = translate_to_en
        self._pipeline_cache: dict[str, dict[str, str]] = {}

    def _read_audio_b64_and_format(self, audio: AudioInput) -> tuple[str, str]:
        if audio.audio_b64:
            audio_b64 = audio.audio_b64
        elif audio.file_path:
            audio_b64 = base64.b64encode(Path(audio.file_path).read_bytes()).decode("ascii")
        else:
            raise ValueError("AudioInput must include file_path or audio_b64")

        mime = (audio.mime_type or "").lower()
        path_ext = Path(audio.file_path).suffix.lower() if audio.file_path else ""
        if "mp3" in mime or path_ext == ".mp3":
            fmt = "mp3"
        elif "ogg" in mime or path_ext == ".ogg":
            fmt = "ogg"
        elif "flac" in mime or path_ext == ".flac":
            fmt = "flac"
        else:
            fmt = "wav"
        return audio_b64, fmt

    def _resolve_asr_endpoint(self, source_lang: str) -> dict[str, str]:
        if self.inference_api_key and self.asr_service_id:
            return {
                "callback_url": self.inference_url,
                "header_name": "Authorization",
                "header_value": self.inference_api_key,
                "service_id": self.asr_service_id,
            }

        if source_lang in self._pipeline_cache:
            return self._pipeline_cache[source_lang]

        if not self.user_id or not self.ulca_api_key:
            raise RuntimeError(
                "Bhashini credentials missing: set (BHASHINI_USER_ID + BHASHINI_ULCA_API_KEY) "
                "or (BHASHINI_INFERENCE_API_KEY + BHASHINI_ASR_SERVICE_ID) in .env."
            )

        tasks: list[dict[str, Any]] = [
            {"taskType": "asr", "config": {"language": {"sourceLanguage": source_lang}}}
        ]
        if self.translate_to_en and source_lang != "en":
            tasks.append(
                {
                    "taskType": "translation",
                    "config": {"language": {"sourceLanguage": source_lang, "targetLanguage": "en"}},
                }
            )

        resp = httpx.post(
            self.config_url,
            headers={"userID": self.user_id, "ulcaApiKey": self.ulca_api_key},
            json={
                "pipelineTasks": tasks,
                "pipelineRequestConfig": {"pipelineId": self.pipeline_id},
            },
            timeout=30.0,
        )
        resp.raise_for_status()
        cfg = resp.json()

        endpoint = cfg["pipelineInferenceAPIEndPoint"]
        api_key_obj = endpoint.get("inferenceApiKey", {})
        resolved = {
            "callback_url": str(endpoint["callbackUrl"]),
            "header_name": str(api_key_obj.get("name", "Authorization")),
            "header_value": str(api_key_obj["value"]),
            "service_id": "",
            "nmt_service_id": "",
        }
        for task_cfg in cfg.get("pipelineResponseConfig", []):
            ttype = task_cfg.get("taskType")
            configs = task_cfg.get("config") or []
            if not configs:
                continue
            if ttype == "asr":
                resolved["service_id"] = str(configs[0]["serviceId"])
            elif ttype == "translation":
                resolved["nmt_service_id"] = str(configs[0]["serviceId"])

        if not resolved["service_id"]:
            raise RuntimeError(f"Bhashini ULCA did not return an ASR serviceId for language '{source_lang}'")

        self._pipeline_cache[source_lang] = resolved
        return resolved

    def _transcribe_bhashini(self, audio: AudioInput, source_lang: str) -> str:
        audio_b64, audio_fmt = self._read_audio_b64_and_format(audio)
        ep = self._resolve_asr_endpoint(source_lang)

        pipeline_tasks: list[dict[str, Any]] = [
            {
                "taskType": "asr",
                "config": {
                    "language": {"sourceLanguage": source_lang},
                    "serviceId": ep["service_id"],
                    "audioFormat": audio_fmt,
                    "samplingRate": self.sampling_rate,
                },
            }
        ]
        if self.translate_to_en and source_lang != "en" and ep.get("nmt_service_id"):
            pipeline_tasks.append(
                {
                    "taskType": "translation",
                    "config": {
                        "language": {"sourceLanguage": source_lang, "targetLanguage": "en"},
                        "serviceId": ep["nmt_service_id"],
                    },
                }
            )

        resp = httpx.post(
            ep["callback_url"],
            headers={ep["header_name"]: ep["header_value"]},
            json={
                "pipelineTasks": pipeline_tasks,
                "inputData": {"audio": [{"audioContent": audio_b64}]},
            },
            timeout=60.0,
        )
        resp.raise_for_status()
        data = resp.json()
        responses = data.get("pipelineResponse") or []
        if not responses:
            return ""
        # If translation ran after ASR, prefer translated English text while keeping fallback to ASR
        last_output = responses[-1].get("output") or []
        if last_output:
            if "target" in last_output[0] and last_output[0]["target"]:
                return str(last_output[0]["target"]).strip()
            if "source" in last_output[0] and last_output[0]["source"]:
                return str(last_output[0]["source"]).strip()
        asr_output = responses[0].get("output") or []
        if asr_output:
            return str(asr_output[0].get("source", "")).strip()
        return ""

    @traceable(run_type="tool", name="bhashini_asr")
    def process(self, audio: AudioInput, language_hint: str | None = None) -> AudioExtraction:
        source_lang = (language_hint or self.default_language or "hi").lower()
        transcript = self._transcribe_bhashini(audio, source_lang)
        return _finalize_audio_extraction(transcript, source_lang, language_hint or source_lang)


class VLMVisionAdapter:
    """Real Open-Source VLM (Ollama / OpenAI-compatible) + Pillow EXIF GPS + OpenCV video keyframe."""

    def __init__(
        self,
        provider: str = "ollama",
        ollama_base_url: str = "http://localhost:11434",
        ollama_vlm_model: str = "qwen2.5vl:7b",
        openai_base_url: str = "",
        openai_api_key: str = "",
        openai_vlm_model: str = "",
    ) -> None:
        self.provider = provider
        self.ollama_base_url = ollama_base_url.rstrip("/")
        self.ollama_vlm_model = ollama_vlm_model
        self.openai_base_url = openai_base_url.strip().rstrip("/")
        self.openai_api_key = openai_api_key.strip()
        self.openai_vlm_model = openai_vlm_model.strip()

    def _load_media(self, items: list[VisionInput]) -> tuple[list[str], GeoLocation | None]:
        images_b64: list[str] = []
        exif_loc: GeoLocation | None = None

        for item in items:
            if item.media_type == "photo":
                loc = extract_exif_gps(file_path=item.file_path, image_b64=item.image_b64)
                if exif_loc is None and loc is not None:
                    exif_loc = loc
                if item.image_b64:
                    images_b64.append(item.image_b64)
                elif item.file_path:
                    images_b64.append(base64.b64encode(Path(item.file_path).read_bytes()).decode("ascii"))
            else:
                if item.file_path:
                    frame_b64 = extract_video_keyframe_b64(item.file_path)
                    if frame_b64:
                        images_b64.append(frame_b64)

        if not images_b64:
            raise ValueError("No readable image or video keyframe found in VisionInput")
        return images_b64, exif_loc

    @traceable(run_type="llm", name="vlm_vision_analysis")
    def process(self, items: list[VisionInput]) -> VisionExtraction:
        images_b64, exif_loc = self._load_media(items)
        prompt = (
            "Analyze these civic grievance media frame(s). Respond ONLY as valid JSON with keys:\n"
            '{"caption": string, "detected_issue": string (e.g. pothole_repair, streetlight_repair, '
            "water_pipeline_leak, garbage_collection, drain_desilting, high_voltage_hazard, "
            'fire_or_gas_hazard, structural_or_manhole_hazard), "hazard_score": float (0.0 to 1.0, '
            'where >= 0.85 indicates immediate life/safety P0 danger), "hazard_category": string or null}.'
        )

        if self.provider == "openai_compatible":
            if not self.openai_base_url or not self.openai_vlm_model:
                raise RuntimeError("OPENAI_BASE_URL and OPENAI_VLM_MODEL are required for openai_compatible vision")
            content_parts: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
            for b64 in images_b64:
                content_parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
            headers = {"Authorization": f"Bearer {self.openai_api_key}"} if self.openai_api_key else {}
            resp = httpx.post(
                f"{self.openai_base_url}/chat/completions",
                headers=headers,
                json={
                    "model": self.openai_vlm_model,
                    "response_format": {"type": "json_object"},
                    "messages": [{"role": "user", "content": content_parts}],
                },
                timeout=60.0,
            )
            resp.raise_for_status()
            raw_content = resp.json()["choices"][0]["message"]["content"]
        else:
            resp = httpx.post(
                f"{self.ollama_base_url}/api/chat",
                json={
                    "model": self.ollama_vlm_model,
                    "stream": False,
                    "format": "json",
                    "messages": [{"role": "user", "content": prompt, "images": images_b64}],
                },
                timeout=180.0,
            )
            resp.raise_for_status()
            raw_content = resp.json()["message"]["content"]

        data = json.loads(raw_content)
        return VisionExtraction(
            caption=str(data.get("caption", "Civic grievance visual evidence")),
            detected_issue=data.get("detected_issue"),
            hazard_score=float(data.get("hazard_score", 0.0)),
            hazard_category=data.get("hazard_category"),
            exif_location=exif_loc,
        )


class TriageLLMAdapterImpl:
    """Real Local LLM (Ollama / OpenAI-compatible) producing strict JSON for TriageOutput validation."""

    def __init__(
        self,
        provider: str = "ollama",
        ollama_base_url: str = "http://localhost:11434",
        ollama_llm_model: str = "qwen2.5:7b-instruct",
        openai_base_url: str = "",
        openai_api_key: str = "",
        openai_llm_model: str = "",
    ) -> None:
        self.provider = provider
        self.ollama_base_url = ollama_base_url.rstrip("/")
        self.ollama_llm_model = ollama_llm_model
        self.openai_base_url = openai_base_url.strip().rstrip("/")
        self.openai_api_key = openai_api_key.strip()
        self.openai_llm_model = openai_llm_model.strip()

    @traceable(run_type="llm", name="semantic_triage_llm")
    def generate_triage_json(
        self,
        canonical: dict[str, Any],
        retry_error: str | None = None,
        attempt: int = 0,
    ) -> str:
        ontology_ref = json.dumps(ontology_prompt_reference(), indent=2)
        sys_prompt = (
            "You are the JanSahayak Semantic Triage Agent for municipal civic grievances.\n"
            "Return ONLY a valid JSON object matching this exact schema:\n"
            "{\n"
            '  "service": string,\n'
            '  "department": string,\n'
            '  "urgency": "P0" | "P1" | "P2" | "P3",\n'
            '  "urgency_score": number (1..100; P3=1..34, P2=35..64, P1=65..84, P0=85..100),\n'
            '  "daily_urgency_escalation": boolean (true if the issue worsens or creates growing safety/structural risk each day it remains unseen before work starts, e.g. big pothole, damaged school building, burst water pipe, open drain; false for chronic/slow-changing issues like ambient air pollution or routine requests),\n'
            '  "daily_urgency_increment": number (0..25; points out of 100 to add per unseen day if daily_urgency_escalation is true, MUST be 0 if false),\n'
            '  "escalation_reason": string or null (brief explanation of why daily escalation is enabled or disabled),\n'
            '  "sla_hours": integer (1..720),\n'
            '  "confidence": float (0.0..1.0),\n'
            '  "jurisdiction_clear": boolean,\n'
            '  "ward_or_gp": string or null,\n'
            '  "issue_summary": string (5..500 chars),\n'
            '  "rationale": non-empty string (10..500 chars explaining the classification and urgency)\n'
            "}\n"
            f"Use this municipal ontology whenever applicable:\n{ontology_ref}"
        )
        user_msg = f"Canonical multimodal intake:\n{json.dumps(canonical, ensure_ascii=False)}"
        if retry_error:
            user_msg += (
                f"\n\nAttempt {attempt} failed Pydantic schema validation with error:\n{retry_error}\n"
                "Correct all fields and output ONLY valid JSON."
            )

        if self.provider == "openai_compatible":
            if not self.openai_base_url or not self.openai_llm_model:
                raise RuntimeError("OPENAI_BASE_URL and OPENAI_LLM_MODEL are required for openai_compatible LLM")
            headers = {"Authorization": f"Bearer {self.openai_api_key}"} if self.openai_api_key else {}
            resp = httpx.post(
                f"{self.openai_base_url}/chat/completions",
                headers=headers,
                json={
                    "model": self.openai_llm_model,
                    "response_format": {"type": "json_object"},
                    "temperature": 0.1,
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_msg},
                    ],
                },
                timeout=180.0,
            )
            resp.raise_for_status()
            return str(resp.json()["choices"][0]["message"]["content"])

        resp = httpx.post(
            f"{self.ollama_base_url}/api/chat",
            json={
                "model": self.ollama_llm_model,
                "stream": False,
                "format": "json",
                "options": {"temperature": 0.1},
                "messages": [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_msg},
                ],
            },
            timeout=60.0,
        )
        resp.raise_for_status()
        return str(resp.json()["message"]["content"])


class SentenceTransformerEmbeddingAdapter:
    """Real local dense vector embeddings via sentence-transformers (384-d)."""

    def __init__(self, model_name: str = "all-MiniLM-L6-v2", dim: int = 384) -> None:
        self.model_name = model_name
        self.dim = dim
        self._model: Any = None

    def _get_model(self) -> Any:
        if self._model is None:
            from sentence_transformers import SentenceTransformer
            self._model = SentenceTransformer(self.model_name)
        return self._model

    @traceable(run_type="embedding", name="sentence_transformer_embed")
    def embed(self, text: str) -> list[float]:
        model = self._get_model()
        vec = model.encode(text, normalize_embeddings=True).tolist()
        if len(vec) > self.dim:
            return [float(x) for x in vec[: self.dim]]
        if len(vec) < self.dim:
            return [float(x) for x in vec] + [0.0] * (self.dim - len(vec))
        return [float(x) for x in vec]


class OllamaEmbeddingAdapter:
    """Real vector embeddings via Ollama /api/embeddings."""

    def __init__(self, base_url: str, model: str, dim: int = 384) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.dim = dim

    @traceable(run_type="embedding", name="ollama_embed")
    def embed(self, text: str) -> list[float]:
        resp = httpx.post(
            f"{self.base_url}/api/embeddings",
            json={"model": self.model, "prompt": text},
            timeout=30.0,
        )
        resp.raise_for_status()
        vec = [float(x) for x in resp.json()["embedding"]]
        if len(vec) > self.dim:
            return vec[: self.dim]
        if len(vec) < self.dim:
            return vec + [0.0] * (self.dim - len(vec))
        return vec


class OpenAIEmbeddingAdapter:
    """Real vector embeddings via OpenAI-compatible /embeddings endpoint."""

    def __init__(self, base_url: str, api_key: str, model: str, dim: int = 384) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.dim = dim

    @traceable(run_type="embedding", name="openai_embed")
    def embed(self, text: str) -> list[float]:
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        resp = httpx.post(
            f"{self.base_url}/embeddings",
            headers=headers,
            json={"model": self.model, "input": text},
            timeout=30.0,
        )
        resp.raise_for_status()
        vec = [float(x) for x in resp.json()["data"][0]["embedding"]]
        if len(vec) > self.dim:
            return vec[: self.dim]
        if len(vec) < self.dim:
            return vec + [0.0] * (self.dim - len(vec))
        return vec
