# JanSahayak Civic Grievance Agent

Production LangGraph + FastAPI civic grievance agent implementing privacy-preserving multimodal intake, P0 emergency fast-path, strict Pydantic semantic triage with bounded self-correction, geo-semantic radar (`pgvector` + `PostGIS`), HITL interrupts, and deterministic dispatch.

## Urgency scoring

The triage model identifies the consequence, affected area, vulnerable locations and signs of deterioration. The backend checks those signals against the complaint and assigns fixed points. Automated routine intake produces P3, P2 or P1. Immediate hazards follow the P0 path, and visual-only alerts enter the control room for verification.

The active queue ranks cases using intrinsic severity, vulnerable context, elapsed time against the service deadline, independent reporters, recurrence and waiting time. Repeat reports have a capped logarithmic influence. Waiting contributes up to 15 ranking points. The officer can expand a case’s score to see each contribution. Resolved cases have their own history tab.

Opening or refreshing the officer dashboard sweeps overdue, unseen complaints. After one service window a complaint moves to L1, and after two windows it moves to L2. Each change creates one audit event. The sweep uses the officer’s department scope.

## Setup & Configuration

The Next.js server authenticates private FastAPI requests with BACKEND_SERVICE_TOKEN. Generate a random secret, set the same value in backend/.env and frontend/.env.local, and restart both servers. SUBMISSIONS_PER_HOUR defaults to 30 per hashed citizen per UTC clock hour.

Production officer login reads OFFICIAL_ACCOUNTS_JSON from the frontend server environment. Each operator ID maps to an object containing its assigned department and individual passcode. Use DM for the district magistrate and ALL for a nodal administrator. Development and explicitly enabled demo deployments support the shared demonstration login.

1. Fill in the required values in `.env`:
   - `CITIZEN_HMAC_SECRET`: 32+ byte random hex key for HMAC-SHA256 citizen hashing.
   - `POSTGRES_PASSWORD` & `DATABASE_URL`: PostgreSQL + `pgvector` + `PostGIS` credentials (or set `DB_BACKEND=sqlite` for local embedded SQLite).
   - **Audio (`AUDIO_PROVIDER`)**: Defaults to `whisper_hf` (`WHISPER_MODEL=openai/whisper-small`) for current testing/usage. To switch to Bhashini later for regional expansion, set `AUDIO_PROVIDER=bhashini` along with `BHASHINI_USER_ID` + `BHASHINI_ULCA_API_KEY` (or `BHASHINI_INFERENCE_API_KEY` + `BHASHINI_ASR_SERVICE_ID`).
   - **LangSmith Traceability**: Set `LANGSMITH_API_KEY` in `.env` (`LANGSMITH_TRACING=true`, `LANGSMITH_PROJECT=jansahayak-civic-agent`) to capture execution traces with input and output content hidden.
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
