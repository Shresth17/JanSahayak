# JanSahayak Civic Grievance Agent

Production LangGraph + FastAPI civic grievance agent implementing privacy-preserving multimodal intake, P0 emergency fast-path, strict Pydantic semantic triage with bounded self-correction, geo-semantic radar (`pgvector` + `PostGIS`), HITL interrupts, and deterministic dispatch.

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
