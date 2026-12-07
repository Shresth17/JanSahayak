"""Adapter factory instantiating real AI providers from Settings."""

from __future__ import annotations

from jansahayak.adapters.base import AdapterBundle
from jansahayak.adapters.providers import (
    BhashiniAudioAdapter,
    CivicTextAdapter,
    IntakeChatAdapterImpl,
    OllamaEmbeddingAdapter,
    OpenAIEmbeddingAdapter,
    SentenceTransformerEmbeddingAdapter,
    TriageLLMAdapterImpl,
    VLMVisionAdapter,
    WhisperAudioAdapter,
)
from jansahayak.config import Settings


def build_adapters(settings: Settings) -> AdapterBundle:
    if settings.embedding_provider == "ollama":
        embed_adapter = OllamaEmbeddingAdapter(
            base_url=settings.ollama_base_url,
            model=settings.ollama_embed_model,
            dim=settings.embedding_dim,
        )
    elif settings.embedding_provider == "openai_compatible":
        embed_adapter = OpenAIEmbeddingAdapter(
            base_url=settings.openai_base_url,
            api_key=settings.openai_api_key,
            model=settings.openai_embed_model,
            dim=settings.embedding_dim,
        )
    else:
        embed_adapter = SentenceTransformerEmbeddingAdapter(
            model_name=settings.sentence_transformer_model,
            dim=settings.embedding_dim,
        )

    if settings.audio_provider == "bhashini":
        audio_adapter = BhashiniAudioAdapter(
            user_id=settings.bhashini_user_id,
            ulca_api_key=settings.bhashini_ulca_api_key,
            pipeline_id=settings.bhashini_pipeline_id,
            config_url=settings.bhashini_config_url,
            inference_url=settings.bhashini_inference_url,
            inference_api_key=settings.bhashini_inference_api_key,
            asr_service_id=settings.bhashini_asr_service_id,
            default_language=settings.bhashini_default_language,
            sampling_rate=settings.bhashini_sampling_rate,
            translate_to_en=settings.bhashini_translate_to_en,
        )
    else:
        audio_adapter = WhisperAudioAdapter(
            provider=settings.audio_provider,
            model=settings.whisper_model,
            device=settings.whisper_device,
            openai_base_url=settings.openai_base_url,
            openai_api_key=settings.openai_api_key,
        )

    return AdapterBundle(
        audio=audio_adapter,
        vision=VLMVisionAdapter(
            provider=settings.llm_provider,
            ollama_base_url=settings.ollama_base_url,
            ollama_vlm_model=settings.ollama_vlm_model,
            openai_base_url=settings.openai_base_url,
            openai_api_key=settings.openai_api_key,
            openai_vlm_model=settings.openai_vlm_model,
        ),
        text=CivicTextAdapter(),
        triage_llm=TriageLLMAdapterImpl(
            provider=settings.llm_provider,
            ollama_base_url=settings.ollama_base_url,
            ollama_llm_model=settings.ollama_llm_model,
            openai_base_url=settings.openai_base_url,
            openai_api_key=settings.openai_api_key,
            openai_llm_model=settings.openai_llm_model,
        ),
        embeddings=embed_adapter,
        intake_chat=IntakeChatAdapterImpl(
            provider=settings.llm_provider,
            ollama_base_url=settings.ollama_base_url,
            ollama_llm_model=settings.ollama_llm_model,
            openai_base_url=settings.openai_base_url,
            openai_api_key=settings.openai_api_key,
            openai_llm_model=settings.openai_llm_model,
        ),
    )
