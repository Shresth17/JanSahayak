"""Application configuration and thresholds for JanSahayak Agent."""

from functools import lru_cache
from typing import Literal
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: Literal["dev", "prod", "test"] = "dev"
    host: str = "0.0.0.0"
    port: int = 8000
    upload_dir: str = "./data/uploads"

    # Privacy (Node 1) - set a 32+ byte random secret in .env
    citizen_hmac_secret: str = ""
    backend_service_token: str = ""
    submissions_per_hour: int = 30

    # LLM & VLM Providers (Node 3 & Vision Agent)
    llm_provider: Literal["ollama", "openai_compatible"] = "ollama"
    ollama_base_url: str = "http://localhost:11434"
    ollama_llm_model: str = "qwen2.5:7b-instruct"
    ollama_vlm_model: str = "qwen2.5vl:7b"

    # Optional OpenAI-compatible server/API (vLLM, LM Studio, OpenAI, Groq, etc.)
    openai_base_url: str = ""
    openai_api_key: str = ""
    openai_llm_model: str = ""
    openai_vlm_model: str = ""

    # Embeddings Provider (Node 4 Geo-Semantic Radar)
    embedding_provider: Literal["sentence_transformers", "ollama", "openai_compatible"] = "sentence_transformers"
    sentence_transformer_model: str = "all-MiniLM-L6-v2"
    ollama_embed_model: str = "nomic-embed-text"
    openai_embed_model: str = "text-embedding-3-small"
    embedding_dim: int = 384

    # Audio Speech-to-Text Provider: whisper_hf | faster_whisper | openai_whisper_api | bhashini
    audio_provider: Literal["whisper_hf", "faster_whisper", "openai_whisper_api", "bhashini"] = "whisper_hf"
    whisper_model: str = "openai/whisper-small"
    whisper_device: str = "cpu"

    # Bhashini ULCA / Dhruva ASR (set AUDIO_PROVIDER=bhashini when expanding to regional production)
    bhashini_user_id: str = ""
    bhashini_ulca_api_key: str = ""
    bhashini_pipeline_id: str = "64392f96daac500b55c543cd"
    bhashini_config_url: str = "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline"
    bhashini_inference_url: str = "https://dhruva-api.bhashini.gov.in/services/inference/pipeline"
    bhashini_inference_api_key: str = ""
    bhashini_asr_service_id: str = ""
    bhashini_default_language: str = "hi"
    bhashini_sampling_rate: int = 16000
    bhashini_translate_to_en: bool = False

    # Database Backend (Case Storage + LangGraph Checkpointer)
    db_backend: Literal["postgres", "sqlite"] = "postgres"
    database_url: str = "postgresql://jansahayak:jansahayak@localhost:5432/jansahayak"
    sqlite_db_path: str = "./data/jansahayak.db"

    # LangSmith Traceability
    langsmith_tracing: bool = True
    langsmith_api_key: str = ""
    langsmith_project: str = "jansahayak-civic-agent"
    langsmith_endpoint: str = "https://api.smith.langchain.com"

    # Flowchart Decision Thresholds
    hazard_p0_threshold: float = 0.85
    confidence_threshold: float = 0.85
    geo_active_threshold: float = 0.85
    geo_no_gps_threshold: float = 0.90
    geo_closed_threshold: float = 0.85

    # Geo-Spatial & Window Parameters
    p0_dedup_radius_m: float = 200.0
    p0_dedup_window_hours: int = 2
    radar_window_days: int = 30
    exif_location_mismatch_m: float = 1000.0

    # Retry & Loop Bounds
    max_clarify_turns: int = 1
    max_intake_turns: int = 12
    max_json_retries: int = 2

    # Priority Boost & Urgency Escalation Parameters (Fold to Active Master Case)
    priority_boost_alpha: float = 1.5
    priority_boost_cap: float = 5.0
    default_starvation_daily_increment: float = 1.0
    corroboration_p2_threshold: int = 2
    corroboration_p1_threshold: int = 3
    corroboration_p0_threshold: int = 5


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
