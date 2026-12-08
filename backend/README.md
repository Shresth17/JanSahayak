# JanSahayak Civic Grievance Agent

Production LangGraph + FastAPI civic grievance agent implementing privacy-preserving multimodal intake, P0 emergency fast-path, strict Pydantic semantic triage with bounded self-correction, geo-semantic radar (`pgvector` + `PostGIS`), HITL interrupts, and deterministic dispatch.

## Urgency scoring

New case scores are kept within their selected urgency tier: P3 1–34.99, P2
35–64.99, P1 65–84.99, and P0 85–95. A new emergency remains P0 and uses the
emergency fast path. Unseen cases normally age by 1 point per day; cases marked
as deteriorating can age by at most 3 points per day. The same daily cap applies
when reading older cases. Aging stops when work starts, and accrued scores can
still reach 100 over time. Existing stored base scores are not rewritten.

The model's classification is an assessment, not a guarantee: the numerical
guardrails keep scores consistent with the chosen tier but do not independently
verify that the tier is correct.

## Setup & Configuration

1. Fill in the required values in `.env`:
   - `CITIZEN_HMAC_SECRET`: 32+ byte random hex key for HMAC-SHA256 citizen hashing.
   - `POSTGRES_PASSWORD` & `DATABASE_URL`: PostgreSQL + `pgvector` + `PostGIS` credentials (or set `DB_BACKEND=sqlite` for local embedded SQLite).
   - **Audio (`AUDIO_PROVIDER`)**: Defaults to `whisper_hf` (`WHISPER_MODEL=openai/whisper-small`) for current testing/usage. To switch to Bhashini later for regional expansion, set `AUDIO_PROVIDER=bhashini` along with `BHASHINI_USER_ID` + `BHASHINI_ULCA_API_KEY` (or `BHASHINI_INFERENCE_API_KEY` + `BHASHINI_ASR_SERVICE_ID`).
   - **LangSmith Traceability**: Set `LANGSMITH_API_KEY` in `.env` (`LANGSMITH_TRACING=true`, `LANGSMITH_PROJECT=jansahayak-civic-agent`) to capture full LangGraph + LLM/VLM/ASR/Embedding traces.
   - `OLLAMA_LLM_MODEL` / `OLLAMA_VLM_MODEL` (or `OPENAI_*` if using an OpenAI-compatible server/API).

2. Start PostgreSQL (`pgvector` + `PostGIS`) and Ollama:
   ```bash
   docker compose up -d
   docker exec -it jansahayak-ollama ollama pull qwen2.5:7b-instruct
   docker exec -it jansahayak-ollama ollama pull qwen2.5vl:7b
   ```

3. Run the FastAPI server:
   ```bash
   python run.py
   # or: python -m uvicorn jansahayak.api.app:get_app --factory --app-dir src --reload --port 8000
   ```

4. Run tests:
   ```bash
   python -m pytest -v
   ```
