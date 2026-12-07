# JanSahayak Backend Agent — Technical Audit & Integration Handoff

> **Audit Scope & Ground Rules:** Read-only audit of `c:\Users\prate\Desktop\JanSahayak Preparation\agent`. Every fact is sourced to exact `[file:line]` or `[observed: ...]` runtime output. No application source code was modified. All live HTTP captures ran against an isolated scratch SQLite instance on ports `8001`–`8004` with `LANGSMITH_TRACING=false`.

---

## 0. Snapshot

### Tech Stack & Verified Versions `[pyproject.toml:1-44]` `[observed: importlib.metadata]`
- **Language / Runtime:** Python `3.12.4` `[observed: python --version]`
- **Web Framework:** `fastapi 0.165.2`, `uvicorn 0.52.4` (`WatchFiles` reloader in dev)
- **Orchestration / State:** `langgraph 1.2.11`, `langgraph-checkpoint-sqlite 3.1.3`, `langgraph-checkpoint-postgres 3.2.1`
- **Validation & Config:** `pydantic 2.14.4`, `pydantic-settings 2.15.0`
- **Observability:** `langsmith 0.14.17`
- **AI / ML / Media:** `httpx 0.28.1`, `sentence-transformers 6.0.1`, `transformers 5.16.1`, `torch 2.6.0+cpu`, `pillow 11.1.0`, `opencv-python 4.11.0.86`
- **Database Drivers:** `psycopg 3.3.9`, `psycopg2-binary 2.9.12` (SQLite built into Python stdlib)

### How to Run & Ports
- **Command:** `python run.py` `[run.py:1-33]` (or `python -m jansahayak.main` `[src/jansahayak/main.py:1-21]`)
- **Default Bind:** `0.0.0.0:8000` (`HOST`, `PORT` env vars) `[src/jansahayak/config.py:16-17]`
- **Docker Services (optional, for Postgres+PostGIS+pgvector & local Ollama):** `docker compose up -d` exposes Postgres on `:5432` and Ollama on `:11434` `[docker-compose.yml:1-32]`. *Note: Docker daemon was not running on the audit host `[observed: docker ps failed]`, so runtime verification ran with `DB_BACKEND=sqlite` and `LLM_PROVIDER=openai_compatible`.*
- **Tests:** `python -m pytest -v` (20 unit/integration tests pass in 3.78s with external HTTP/model calls mocked in `tests/conftest.py`) `[observed: pytest]`.

### Environment Variables `[src/jansahayak/config.py:8-90]` `[docker-compose.yml:8-10]`
*(Values and secrets omitted per audit rules.)*

| Name | Purpose | Required | Default / Format |
| :--- | :--- | :--- | :--- |
| `APP_ENV` | `dev` enables Uvicorn reload (`*.py`, `.env`); `prod`/`test` disables reload | No | `dev` |
| `HOST` | Bind host | No | `0.0.0.0` |
| `PORT` | Bind port | No | `8000` |
| `UPLOAD_DIR` | Local disk directory for multipart uploads | No | `./data/uploads` |
| `CITIZEN_HMAC_SECRET` | HMAC-SHA256 secret for hashing `citizen_id`; startup fails if empty | **Yes** | `""` (32+ byte hex) |
| `LLM_PROVIDER` | LLM & VLM provider (`ollama` \| `openai_compatible`) | No | `ollama` |
| `OLLAMA_BASE_URL` | Ollama server URL | If `ollama` | `http://localhost:11434` |
| `OLLAMA_LLM_MODEL` | Ollama model for Node 3 triage | If `ollama` | `qwen2.5:7b-instruct` |
| `OLLAMA_VLM_MODEL` | Ollama VLM for vision hazard scoring | If `ollama` | `qwen2.5vl:7b` |
| `OPENAI_BASE_URL` | OpenAI-compatible base URL | If `openai_compatible` | `""` (e.g. `https://api.openai.com/v1`) |
| `OPENAI_API_KEY` | Bearer key for OpenAI-compatible endpoints | If `openai_compatible` | `""` |
| `OPENAI_LLM_MODEL` | Model name for Node 3 triage | If `openai_compatible` | `""` (e.g. `gpt-4o-mini`) |
| `OPENAI_VLM_MODEL` | Model name for VLM vision analysis | If `openai_compatible` | `""` (e.g. `gpt-4o-mini`) |
| `OPENAI_EMBED_MODEL` | Embedding model if `EMBEDDING_PROVIDER=openai_compatible` | If `openai_compatible` | `text-embedding-3-small` |
| `EMBEDDING_PROVIDER` | `sentence_transformers` \| `ollama` \| `openai_compatible` | No | `sentence_transformers` |
| `SENTENCE_TRANSFORMER_MODEL` | HuggingFace SentenceTransformer model | If `sentence_transformers` | `all-MiniLM-L6-v2` |
| `OLLAMA_EMBED_MODEL` | Ollama embedding model | If `ollama` | `nomic-embed-text` |
| `EMBEDDING_DIM` | Vector dimension (must match DB `vector(384)`) | No | `384` |
| `AUDIO_PROVIDER` | `whisper_hf` \| `faster_whisper` \| `openai_whisper_api` \| `bhashini` | No | `whisper_hf` |
| `WHISPER_MODEL` | Whisper model ID or size | If Whisper | `openai/whisper-small` |
| `WHISPER_DEVICE` | Torch/CTranslate2 device (`cpu`, `cuda:0`) | If Whisper | `cpu` |
| `BHASHINI_USER_ID` | Bhashini ULCA User ID | If `bhashini` (ULCA) | `""` |
| `BHASHINI_ULCA_API_KEY` | Bhashini ULCA API key | If `bhashini` (ULCA) | `""` |
| `BHASHINI_PIPELINE_ID` | ULCA pipeline ID | If `bhashini` | `64392f96daac500b55c543cd` |
| `BHASHINI_CONFIG_URL` | ULCA `getModelsPipeline` URL | No | `https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline` |
| `BHASHINI_INFERENCE_URL` | Dhruva inference pipeline URL | No | `https://dhruva-api.bhashini.gov.in/services/inference/pipeline` |
| `BHASHINI_INFERENCE_API_KEY` | Direct Dhruva auth key (skips ULCA lookup) | If direct `bhashini` | `""` |
| `BHASHINI_ASR_SERVICE_ID` | Direct Dhruva ASR service ID | If direct `bhashini` | `""` |
| `BHASHINI_DEFAULT_LANGUAGE` | Fallback ISO language code | No | `hi` |
| `BHASHINI_SAMPLING_RATE` | Audio sample rate in Hz | No | `16000` |
| `BHASHINI_TRANSLATE_TO_EN` | Append Bhashini NMT translation task after ASR | No | `false` |
| `DB_BACKEND` | `postgres` \| `sqlite` | No | `postgres` |
| `DATABASE_URL` | PostgreSQL DSN | If `postgres` | `postgresql://jansahayak:jansahayak@localhost:5432/jansahayak` |
| `SQLITE_DB_PATH` | SQLite database file path | If `sqlite` | `./data/jansahayak.db` |
| `POSTGRES_USER` | Used by `docker-compose.yml` only | Docker only | `jansahayak` |
| `POSTGRES_PASSWORD` | Used by `docker-compose.yml` only | Docker only | `change_this_db_password` |
| `POSTGRES_DB` | Used by `docker-compose.yml` only | Docker only | `jansahayak` |
| `LANGSMITH_TRACING` | Enable LangSmith tracing if API key set | No | `true` |
| `LANGSMITH_API_KEY` | LangSmith API key | If tracing | `""` |
| `LANGSMITH_PROJECT` | LangSmith project name | No | `jansahayak-civic-agent` |
| `LANGSMITH_ENDPOINT` | LangSmith API endpoint | No | `https://api.smith.langchain.com` |
| `HAZARD_P0_THRESHOLD` | P0 fast-path hazard score cutoff | No | `0.85` |
| `CONFIDENCE_THRESHOLD` | Node 5 HITL confidence gate cutoff | No | `0.85` |
| `GEO_ACTIVE_THRESHOLD` | Cosine threshold for active GPS fold | No | `0.85` |
| `GEO_NO_GPS_THRESHOLD` | Cosine threshold for Ward/GP fold without GPS | No | `0.90` |
| `GEO_CLOSED_THRESHOLD` | Cosine threshold for closed `<30d` fake-closure match | No | `0.85` |
| `P0_DEDUP_RADIUS_M` | P0 spatial dedup radius (meters) | No | `200.0` |
| `P0_DEDUP_WINDOW_HOURS` | P0 temporal dedup window (hours) | No | `2` |
| `RADAR_WINDOW_DAYS` | Geo-Semantic Radar lookback window (days) | No | `30` |
| `EXIF_LOCATION_MISMATCH_M` | Distance threshold flagging EXIF vs pin mismatch | No | `1000.0` |
| `MAX_CLARIFY_TURNS` | Max citizen clarification interrupts per thread | No | `1` |
| `MAX_JSON_RETRIES` | Max Node 3 bounded self-correction retries | No | `2` |
| `PRIORITY_BOOST_ALPHA` | Log priority boost multiplier `alpha` | No | `1.5` |
| `PRIORITY_BOOST_CAP` | Max priority boost cap | No | `5.0` |

### Capability Status Matrix

| Capability | Status | Evidence / Notes |
| :--- | :--- | :--- |
| Citizen Login / Auth / Sessions | `NOT IMPLEMENTED` | Zero auth routes/middleware `[src/jansahayak/api/app.py:1-205]` `[observed: 01_login.json]` |
| Conversations & Message History | `PARTIAL` | Thread state checkpointed in LangGraph per `thread_id`, no `/conversations` or message list table `[src/jansahayak/service.py:104-149]` |
| Text Intake & Cleanup | `IMPLEMENTED` | JSON & multipart text intake, whitespace/punctuation cleanup `[src/jansahayak/privacy.py:77-84]` `[observed: 02_text_only_receipt.json]` |
| Audio Intake (STT) | `IMPLEMENTED` | `WhisperAudioAdapter` (`whisper_hf`) verified live; `faster_whisper`, `openai_whisper_api`, and `bhashini` implemented in code (unverified live) `[src/jansahayak/adapters/providers.py:55-316]` `[observed: 03_voice_photo_hindi.json]` |
| Image / Video Intake (VLM) | `IMPLEMENTED` | Photos verified live via `gpt-4o-mini` `[observed: 09_hitl_operator.json]`; OpenCV video keyframe sampling implemented (`UNVERIFIED` live) `[src/jansahayak/media.py:83-100]` |
| EXIF / GPS Extraction | `IMPLEMENTED` | Pillow `GPSInfo` IFD DMS->decimal extraction verified live `[src/jansahayak/media.py:37-80]` `[observed: 09_hitl_operator.json]` |
| PII Vault / Hashing & Masking | `PARTIAL` | HMAC-SHA256 `citizen_hash` & regex masking implemented; **no reversible PII vault table** exists `[src/jansahayak/privacy.py:18-52]` `[src/jansahayak/nodes/router.py:24-30]` |
| Language Handling | `PARTIAL` | Unicode-block script detector (`hi/bn/ta/te/kn/en`) + `language_hint`; agent prompts/messages are English-only `[src/jansahayak/privacy.py:55-74]` `[src/jansahayak/nodes/dispatch.py:141-160]` |
| Clarifier Interrupt & Resume | `IMPLEMENTED` | LangGraph `interrupt()` + `Command(resume=...)` max 1 turn, delta-only Turn 2 `[src/jansahayak/nodes/emergency.py:94-130]` `[observed: 04_clarifier_resume.json]` |
| Semantic Triage + Self-Correction | `IMPLEMENTED` | Strict `TriageOutput` Pydantic validation + max 2 retries `[src/jansahayak/nodes/triage.py:18-88]` `[observed: 02_text_only_receipt.json]` |
| IGRS / RTI Pre-Filter | `NOT IMPLEMENTED` | Non-grievance/RTI queries fall through to `General Municipal Grievance` `[observed: 06_rti_igrs_redirect.json]` |
| Duplicate Folding | `IMPLEMENTED` | Geo-semantic cosine + Haversine/`ST_DWithin` + unique `(case_id, citizen_hash)` + capped log boost `[src/jansahayak/storage/sqlite_store.py:203-344]` `[observed: 07_duplicate_open_fold.json]` |
| Fake-Closure Radar | `IMPLEMENTED` | Closed `<30d` match re-opens as `REOPENED_L2`, `escalation_level=2`, inserts `dm_audit_feed` `[src/jansahayak/storage/sqlite_store.py:346-389]` `[observed: 08_fake_closure_reopen.json]` |
| Confidence Gate / HITL | `IMPLEMENTED` | `HITL_TRIAGE` (after 2 JSON failures) & `HITL_OPERATOR` (`conf<0.85` / unclear jurisdiction / unresolved conflict) `[src/jansahayak/nodes/dispatch.py:17-85]` `[observed: 09_hitl_operator.json]` |
| Deterministic Routing & Ledger | `IMPLEMENTED` | Queue map, urgency SLA caps, policy tags, `audit_ledger` `[src/jansahayak/rules/engine.py:18-83]` |
| SLA / Escalation Timers | `NOT IMPLEMENTED` | `sla_hours` is stored as an integer, **no background clock/timer/cron** advances L0->L1->L2 on breach `[src/jansahayak/storage/sqlite_store.py:58-79]` |
| Receipts / TTS | `PARTIAL` | Text receipt (`DispatchReceipt.citizen_message`) & `emergency_112_warning` bool implemented; **no TTS / audio reply URL** `[src/jansahayak/schemas/triage.py:107-121]` |
| Analytics Rollup | `PARTIAL` | Basic counts (`total`, `active`, `reopened_l2`, `p0_incidents`, `by_department`, `by_urgency`) only `[src/jansahayak/storage/sqlite_store.py:710-732]` |
| Cartridge Switching | `NOT IMPLEMENTED` | Static Python dicts in `ontology.py`; no `/api/portal-config` `[src/jansahayak/rules/ontology.py:28-143]` `[observed: 11_cartridge_switch.json]` |
| Officer Auth / RBAC | `NOT IMPLEMENTED` | All `/api/v1/official/*` routes are completely unauthenticated `[src/jansahayak/api/app.py:145-199]` |
| Realtime SSE / WebSocket | `NOT IMPLEMENTED` | Synchronous HTTP request/response + polling `GET /api/v1/citizen/grievances/{thread_id}` only `[src/jansahayak/api/app.py:74-141]` |

---

## 1. Architecture as built

### Component Diagram
```mermaid
flowchart LR
    UP["Citizen Portal / Client"] -->|"HTTP JSON or Multipart"| API["FastAPI App (src/jansahayak/api/app.py)"]
    OP["Official Portal / Client"] -->|"HTTP JSON"| API
    API --> SVC["JanSahayakService (src/jansahayak/service.py)"]
    SVC -->|"invoke / Command(resume)"| LG["LangGraph StateGraph (src/jansahayak/graph.py)"]

    LG -->|"ASR"| WH["WhisperAudioAdapter (transformers / faster-whisper / OpenAI) OR BhashiniAudioAdapter"]
    LG -->|"Vision + EXIF"| VLM["VLMVisionAdapter (OpenAI-compat or Ollama) + Pillow + OpenCV"]
    LG -->|"Triage JSON"| LLM["TriageLLMAdapterImpl (OpenAI-compat or Ollama)"]
    LG -->|"384-d Vectors"| EMB["SentenceTransformerEmbeddingAdapter (local HF) / Ollama / OpenAI"]
    LG -->|"Persist Cases & Audit"| REPO["SQLiteCaseRepository (active) / PostgresCaseRepository (pgvector+PostGIS)"]
    LG -->|"Checkpoints"| CP["SqliteSaver (active) / PostgresSaver"]
    SVC -.->|"LANGSMITH_TRACING=true"| LS["LangSmith API"]
```

### External Dependencies & Real vs Behind-a-Flag Status `[src/jansahayak/adapters/registry.py:19-81]` `[src/jansahayak/adapters/providers.py:1-572]`
- **Triage LLM (`TriageLLMAdapterImpl`):** Real HTTP (`httpx.post`) to OpenAI-compatible `/chat/completions` (verified live with `gpt-4o-mini`) or Ollama `/api/chat` (`qwen2.5:7b-instruct`, behind `LLM_PROVIDER=ollama`, `UNVERIFIED` live).
- **Vision VLM (`VLMVisionAdapter`):** Real HTTP (`httpx.post`) to OpenAI-compatible `/chat/completions` (verified live with `gpt-4o-mini`) or Ollama `/api/chat` (`qwen2.5vl:7b`, behind `LLM_PROVIDER=ollama`, `UNVERIFIED` live). Uses Pillow for EXIF GPS and OpenCV for video keyframes.
- **Speech-to-Text (`WhisperAudioAdapter` / `BhashiniAudioAdapter`):**
  - Default `AUDIO_PROVIDER=whisper_hf`: real `transformers.pipeline("automatic-speech-recognition", model="openai/whisper-small")` (verified live).
  - Alternatives behind `AUDIO_PROVIDER`: `faster_whisper` (`UNVERIFIED` live, requires optional `faster-whisper` package), `openai_whisper_api` (`UNVERIFIED` live), `bhashini` (`BhashiniAudioAdapter` supporting ULCA `getModelsPipeline` + Dhruva inference + optional NMT `translation`, `UNVERIFIED` live against real Bhashini servers; unit-tested with stubbed HTTP).
- **TTS & Translation:** No TTS provider exists (`NOT IMPLEMENTED`). Translation exists *only* as an optional Bhashini NMT pipeline task when `AUDIO_PROVIDER=bhashini` and `BHASHINI_TRANSLATE_TO_EN=true` `[src/jansahayak/adapters/providers.py:213-282]`.
- **Embeddings (`SentenceTransformerEmbeddingAdapter`):** Real local `sentence_transformers.SentenceTransformer` (verified live with `paraphrase-multilingual-MiniLM-L12-v2`, 384-d). Alternatives behind `EMBEDDING_PROVIDER`: `ollama` (`nomic-embed-text`) and `openai_compatible` (`text-embedding-3-small`), both `UNVERIFIED` live.
- **No mock backend remains** in `src/` (removed in earlier refactor; `tests/conftest.py` provides test stubs for `pytest` only).

### Execution Model (Sync vs Async)
- Every FastAPI route handler in `src/jansahayak/api/app.py` is a **synchronous `def`** running inside FastAPI's anyio threadpool (`self.graph.invoke(...)` blocks the HTTP request until the graph hits `END` or a LangGraph `interrupt()`) `[src/jansahayak/api/app.py:74-199]` `[src/jansahayak/service.py:162-218]`.
- **No background worker, Celery/RQ queue, cron, or streaming SSE/WebSocket** exists `[observed: repo tree]`.
- Responses return synchronously in the HTTP response body (`dict`), while case records, checkpoints, and `agent_threads` metadata are persisted synchronously to SQLite (or Postgres) before returning.

---

## 2. Agent / LangGraph internals

### Full State Schema (`AgentState`) `[src/jansahayak/state.py:9-67]`
```python
class AgentState(TypedDict, total=False):
    # Conversation & identity
    thread_id: str
    turn: int
    citizen_hash: str
    channel: str

    # Payloads (Node 1 handles Raw on Turn 1, Delta-Only on Turn 2)
    raw_payload: dict[str, Any]
    delta_payload: dict[str, Any] | None
    active_modalities: list[str]

    # Parallel modality agent outputs
    audio_result: dict[str, Any] | None
    vision_result: dict[str, Any] | None
    text_result: dict[str, Any] | None

    # Node 2: Cross-Modal Fusion
    canonical: dict[str, Any]
    modality_conflicts: list[dict[str, Any]]
    hazard_score: float
    hazard_category: str | None

    # Emergency Fast-Path
    is_p0_emergency: bool
    p0_master_id: str | None
    p0_desk_queue: str | None

    # Active Clarification Interrupt (max 1 turn)
    clarify_retries: int
    clarification_prompt: str | None
    clarification_missing_slots: list[str]

    # Node 3: Semantic Triage + Bounded Self-Correction + HITL Triage
    triage_raw_json: str | None
    triage_output: dict[str, Any] | None
    triage_error: str | None
    json_retries: int
    human_verified: bool

    # Node 4: Geo-Semantic Radar & Case Actions
    embedding: list[float]
    radar_match: dict[str, Any] | None
    case_action: Literal["FOLD", "FAKE_CLOSURE", "NEW_CASE", "P0_FAST_PATH"] | None
    master_case_id: str | None
    unique_reporter_count: int
    priority_score: float
    escalation_level: int

    # Node 5: HITL Operator Interrupt
    hitl_resolution: dict[str, Any] | None

    # Node 6 & 7: Rules Engine & Dispatch
    routing_decision: dict[str, Any] | None
    dispatch_result: dict[str, Any] | None
    status: str

    # Append-only audit log across nodes
    audit_log: Annotated[list[dict[str, Any]], operator.add]
```

### Registered Graph Nodes (17 Nodes) `[src/jansahayak/graph.py:51-71]`

| Node Name | Purpose | Inputs Read | Outputs Written | Model / Tool Used | Failure Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `privacy_router` `[nodes/router.py:16-60]` | HMAC-SHA256 `citizen_hash`, redact `raw_payload.citizen_id`, detect Turn 1 vs Turn 2 delta modalities | `turn`, `raw_payload`, `delta_payload`, `citizen_hash` | `turn`, `citizen_hash`, `channel`, `raw_payload`, `active_modalities`, `status`, `audit_log` | `hmac` + `hashlib.sha256` | Defaults missing `citizen_id` to `"anonymous"` |
| `audio_agent` `[nodes/router.py:78-94]` | Transcribe audio, mask PII, detect language & urgency | `turn`, `delta_payload`, `raw_payload` | `audio_result`, `audit_log` | `WhisperAudioAdapter` / `BhashiniAudioAdapter` | Unhandled exception -> HTTP 500 |
| `vision_agent` `[nodes/router.py:97-120]` | Extract EXIF GPS / video keyframes, run VLM hazard analysis | `turn`, `delta_payload`, `raw_payload` | `vision_result`, `audit_log` | Pillow + OpenCV + `VLMVisionAdapter` | Unhandled exception -> HTTP 500 `[observed: 12_wrong_mime_upload.json]` |
| `text_normalizer` `[nodes/router.py:123-146]` | Mask PII, clean noise, detect script language | `turn`, `delta_payload`, `raw_payload` | `text_result`, `audit_log` | `CivicTextAdapter` | Empty/missing text returns `{}` |
| `cross_modal_fusion` `[nodes/fusion.py:22-146]` | Incremental merge to `CanonicalIntake`, compute max hazard, detect issue & EXIF/pin conflicts, check missing slots | `canonical`, `raw_payload`, `delta_payload`, `audio_result`, `vision_result`, `text_result` | `canonical`, `modality_conflicts`, `hazard_score`, `hazard_category`, `delta_payload=None`, `audit_log` | `detect_civic_signal`, `haversine_meters` | Sets `missing_slots` if location/description missing |
| `p0_fast_path` `[nodes/emergency.py:29-75]` | 200m/2h P0 dedup, mint/attach `P0-*` ID, deterministic desk map | `canonical`, `hazard_category`, `citizen_hash`, `thread_id` | `is_p0_emergency`, `p0_master_id`, `p0_desk_queue`, `master_case_id`, `case_action`, `unique_reporter_count`, `escalation_level=2`, `audit_log` | `CaseRepository.find_or_create_p0` | DB error -> HTTP 500 |
| `active_clarification` `[nodes/emergency.py:94-130]` | Pause graph via `interrupt()` asking citizen for missing slots/conflicts | `canonical`, `modality_conflicts`, `clarify_retries`, `thread_id` | `clarify_retries`, `clarification_prompt`, `clarification_missing_slots`, `delta_payload`, `status`, `audit_log` | `langgraph.types.interrupt` | Non-dict resume coerced to `{"text": str(...)}` |
| `semantic_triage` `[nodes/triage.py:18-64]` | Call LLM for strict `TriageOutput` JSON & validate via Pydantic | `canonical`, `triage_error`, `json_retries` | `triage_raw_json`, `triage_output`, `triage_error`, `audit_log` | `TriageLLMAdapterImpl` + `TriageOutput` | On `ValidationError`/`JSONDecodeError`, sets `triage_output=None`, `triage_error=str(exc)` |
| `self_correction` `[nodes/triage.py:81-87]` | Increment `json_retries` before retrying `semantic_triage` | `json_retries` | `json_retries`, `audit_log` | Pure state update | Bounded by `MAX_JSON_RETRIES=2` |
| `hitl_triage` `[nodes/triage.py:90-131]` | Pause graph via `interrupt()` for manual valid `TriageOutput` JSON; log correction | `thread_id`, `canonical`, `triage_raw_json`, `triage_error`, `json_retries` | `triage_output`, `triage_error=None`, `human_verified=True`, `status`, `audit_log` | `langgraph.types.interrupt`, `repo.log_triage_correction` | Raises `ValidationError` -> HTTP 400 if operator sends invalid JSON `[api/app.py:154]` |
| `geo_semantic_radar` `[nodes/radar.py:14-63]` | Embed issue + search 30d window by `dept+service` & dynamic radius (or Ward/GP fallback) | `canonical`, `triage_output` | `embedding`, `radar_match`, `audit_log` | `EmbeddingAdapter` + `repo.search_geo_semantic` | Embedding HTTP/model error -> HTTP 500 |
| `fold_case` `[nodes/radar.py:77-107]` | Upsert `(case_id, citizen_hash)` & apply capped log priority boost | `radar_match`, `citizen_hash` | `case_action="FOLD"`, `master_case_id`, `unique_reporter_count`, `priority_score`, `escalation_level`, `audit_log` | `repo.fold_to_master_case` | `KeyError` if case missing |
| `fake_closure` `[nodes/radar.py:110-141]` | Reopen closed case at `REOPENED_L2`, `escalation_level=2`, insert `dm_audit_feed` | `radar_match`, `citizen_hash`, `triage_output` | `case_action="FAKE_CLOSURE"`, `master_case_id`, `unique_reporter_count`, `priority_score`, `escalation_level`, `audit_log` | `repo.reopen_fake_closure` | `KeyError` if case missing |
| `create_case` `[nodes/radar.py:144-181]` | Insert new `master_cases` row + `case_citizens` link | `canonical`, `triage_output`, `citizen_hash`, `embedding`, `channel` | `case_action="NEW_CASE"`, `master_case_id`, `unique_reporter_count=1`, `priority_score`, `escalation_level=0`, `audit_log` | `repo.create_master_case` | DB error -> HTTP 500 |
| `hitl_operator` `[nodes/dispatch.py:35-85]` | Pause graph via `interrupt()` for officer confirm/override & conflict resolution | `thread_id`, `master_case_id`, `case_action`, `triage_output`, `modality_conflicts`, `canonical` | `hitl_resolution`, `modality_conflicts`, `human_verified=True`, `status`, `audit_log` | `langgraph.types.interrupt`, `repo.log_triage_correction` | Defaults non-dict resume to `{"action": "confirm"}` |
| `rules_engine` `[nodes/dispatch.py:88-122]` | Deterministic queue map, SLA cap, L2 override for fake-closure, write `audit_ledger` | `is_p0_emergency`, `triage_output`, `hitl_resolution`, `human_verified`, `case_action`, `master_case_id` | `routing_decision`, `escalation_level`, `audit_log` | `evaluate_routing_rules`, `repo.assign_case_queue`, `repo.append_audit_ledger` | Falls back to `QUEUE_GENERAL_HELPDESK` / generated `QUEUE_<DEPT>` |
| `dispatch_analytics` `[nodes/dispatch.py:125-205]` | Build `DispatchReceipt` (with 112 warning if P0), save `dispatch_events` & `audit_ledger` | `routing_decision`, `master_case_id`, `case_action`, `unique_reporter_count`, `priority_score`, `thread_id` | `dispatch_result`, `status="TICKETED"`, `audit_log` | `repo.save_dispatch_event`, `repo.append_audit_ledger` | DB error -> HTTP 500 |

### Edges & Conditional Routing `[src/jansahayak/graph.py:74-148]`

| Source | Condition / Function | Target(s) | Exact Code Condition |
| :--- | :--- | :--- | :--- |
| `START` | Static edge | `privacy_router` | Always `[graph.py:74]` |
| `privacy_router` | `route_modalities` `[nodes/router.py:63-75]` | Parallel `[Send("audio_agent"), Send("vision_agent"), Send("text_normalizer")]` OR `"cross_modal_fusion"` | Sends for each modality present in `active_modalities`; if empty (e.g. location-only Turn 2), returns `"cross_modal_fusion"` |
| `audio_agent`, `vision_agent`, `text_normalizer` | Fan-in static edges | `cross_modal_fusion` | Barrier join after all parallel `Send` branches finish `[graph.py:80-82]` |
| `cross_modal_fusion` | `route_after_fusion` `[graph.py:88-101]` (`make_hazard_router` + `make_completeness_router`) | `p0_fast_path` \| `active_clarification` \| `semantic_triage` | 1) `hazard_score >= 0.85` AND `canonical["location"] is not None` -> `p0_fast_path` `[emergency.py:18-24]`; 2) Else if (`missing_slots` or unresolved `modality_conflicts`) AND `clarify_retries < 1` -> `active_clarification` `[emergency.py:81-89]`; 3) Else -> `semantic_triage` |
| `p0_fast_path` | Static edge | `rules_engine` | Always `[graph.py:104]` |
| `active_clarification` | Static edge (after `interrupt()` resumes) | `privacy_router` | Always `[graph.py:107]` |
| `semantic_triage` | `route_json_validation` `[nodes/triage.py:70-76]` | `geo_semantic_radar` \| `self_correction` \| `hitl_triage` | `triage_output is not None` -> `geo_semantic_radar`; else if `json_retries < 2` -> `self_correction`; else -> `hitl_triage` |
| `self_correction` | Static edge | `semantic_triage` | Always `[graph.py:119]` |
| `hitl_triage` | Static edge (after `interrupt()` resumes) | `geo_semantic_radar` | Always `[graph.py:120]` |
| `geo_semantic_radar` | `route_geo_match` `[nodes/radar.py:66-74]` | `fold_case` \| `fake_closure` \| `create_case` | `match_status == "ACTIVE_MATCH"` -> `fold_case`; `"CLOSED_RECURRENCE"` -> `fake_closure`; else -> `create_case` |
| `fold_case`, `fake_closure`, `create_case` | `route_confidence_gate` `[nodes/dispatch.py:20-30]` | `rules_engine` \| `hitl_operator` | `human_verified == True` OR (`confidence >= 0.85` AND `jurisdiction_clear == True` AND no unresolved `modality_conflicts`) -> `rules_engine`; else -> `hitl_operator` |
| `hitl_operator` | Static edge (after `interrupt()` resumes) | `rules_engine` | Always `[graph.py:144]` |
| `rules_engine` -> `dispatch_analytics` -> `END` | Static edges | `END` | Always `[graph.py:147-148]` |

### Interrupt / Resume Mechanics (Clarifier & HITL) `[src/jansahayak/service.py:27-239]`
- **Checkpointer:** `SqliteSaver` (`DB_BACKEND=sqlite`) or `PostgresSaver` (`DB_BACKEND=postgres`), initialized with `.setup()` `[src/jansahayak/service.py:27-52]`.
- **Paused Run Identifier:** Only `thread_id` (`THR-<12-hex>`) in `configurable={"thread_id": thread_id}` `[src/jansahayak/service.py:88,152]`. There is **no separate `interrupt_id` passed by the client**; `_inspect_thread()` reads `snapshot = self.graph.get_state(cfg)` and extracts `snapshot.tasks[i].interrupts[0].value` `[src/jansahayak/service.py:106-116]`.
- **Clarifier Resume (`ACTIVE_CLARIFICATION`):**
  - Paused payload contains `{"interrupt_type": "ACTIVE_CLARIFICATION", "thread_id", "prompt", "missing_slots", "unresolved_conflicts"}` `[nodes/emergency.py:114-120]`.
  - Client resumes the exact same run via `POST /api/v1/citizen/grievances/{thread_id}/clarify` with `ClarifyResumeRequest` (`{"reply": DeltaPayload}`) `[api/app.py:129-134]`.
  - `service.resume_clarification` validates `pending.get("interrupt_type") == "ACTIVE_CLARIFICATION"` before calling `self.graph.invoke(Command(resume=req.reply.model_dump()), ...)` `[service.py:173-185]`.
  - **Max clarifier turns:** `MAX_CLARIFY_TURNS = 1` (`clarify_retries < 1`) `[config.py:84]` `[nodes/emergency.py:87]`. After 1 reply, Turn 2 runs `privacy_router` -> `cross_modal_fusion`, and even if conflicts/missing slots remain, `route_completeness_check` proceeds to `semantic_triage` (carrying conflict flags to `hitl_operator`).
  - **Stale / Duplicate Reply:** Sending `/clarify` again when `interrupt_type != "ACTIVE_CLARIFICATION"` raises `ValueError`, mapped to **HTTP `409 Conflict`** (`{"detail": "Thread ... is not awaiting ACTIVE_CLARIFICATION (status=TICKETED)"}`) `[service.py:176-177]` `[api/app.py:134]` `[observed: 05_stale_clarifier_reply.json]`.
- **HITL Interrupts (`HITL_TRIAGE` & `HITL_OPERATOR`):**
  - Any interrupted thread is persisted in `agent_threads (thread_id, status, interrupt_type, master_case_id)` via `repo.upsert_thread(...)` `[service.py:126-132]`.
  - `GET /api/v1/official/hitl/queue` queries `repo.list_threads(interrupt_types=("HITL_TRIAGE", "HITL_OPERATOR"))` and re-reads live snapshot interrupt payloads `[service.py:223-239]`.
  - Resumed via `POST /api/v1/official/hitl/{thread_id}/triage` (`ManualTriageResumeRequest`) or `POST /api/v1/official/hitl/{thread_id}/resolve` (`OperatorHitlResumeRequest`), both logging to `triage_corrections` and setting `human_verified = True` `[nodes/triage.py:108-119]` `[nodes/dispatch.py:63-74]`.

### Hardcoded Thresholds & Constants
- `Settings` defaults `[src/jansahayak/config.py:71-89]`: `hazard_p0_threshold=0.85`, `confidence_threshold=0.85`, `geo_active_threshold=0.85`, `geo_no_gps_threshold=0.90`, `geo_closed_threshold=0.85`, `p0_dedup_radius_m=200.0`, `p0_dedup_window_hours=2`, `radar_window_days=30`, `exif_location_mismatch_m=1000.0`, `max_clarify_turns=1`, `max_json_retries=2`, `priority_boost_alpha=1.5`, `priority_boost_cap=5.0`.
- `_URGENCY_SLA_CAP` `[src/jansahayak/rules/engine.py:10-15]`: `{"P0": 2, "P1": 24, "P2": 72, "P3": 168}`; fake-closure further caps SLA at `min(enforced_sla, 12)` `[rules/engine.py:65]`.
- `_URGENCY_BASE_PRIORITY` `[sqlite_store.py:17-22]`, `[postgres_store.py:15-20]`: `{"P0": 10.0, "P1": 5.0, "P2": 2.0, "P3": 1.0}`.
- Minimum description length check `< 8` chars `[nodes/fusion.py:110]`.
- Audio urgency boost keywords `("urgent", "emergency", "immediately", "danger", "bachao")` -> `0.85` `[adapters/providers.py:44-45]`.
- Geo-Radar SQL `LIMIT 10` in Postgres `[postgres_store.py:121,139]`.

### Prompts & LLM Output Schema
- **No external prompt files** exist; prompts are inline Python strings in `src/jansahayak/adapters/providers.py`:
  1. Vision prompt (`VLMVisionAdapter.process`) `[providers.py:359-365]`: asks for JSON `{"caption", "detected_issue", "hazard_score", "hazard_category"}`.
  2. Triage prompt (`TriageLLMAdapterImpl.generate_triage_json`) `[providers.py:436-459]`: injects `ontology_prompt_reference()` (all `(department, service, default_sla_hours)` from `DEPARTMENT_ONTOLOGY`), canonical intake JSON, and any previous Pydantic `retry_error`.
- **Validated Output Schema (`TriageOutput`) `[src/jansahayak/schemas/triage.py:59-78]`:**
```python
class TriageOutput(BaseModel):
    """Strict Pydantic JSON output required from Node 3 (Semantic Triage Agent)."""

    service: str = Field(..., min_length=2, max_length=120)
    department: str = Field(..., min_length=2, max_length=120)
    urgency: UrgencyLevel
    sla_hours: int = Field(..., ge=1, le=720)
    confidence: float = Field(..., ge=0.0, le=1.0)
    jurisdiction_clear: bool = True
    ward_or_gp: str | None = None
    issue_summary: str = Field(..., min_length=5, max_length=500)
    rationale: str = Field(..., min_length=3, max_length=500)
```

---

## 3. Cartridge system

**Status: `NOT IMPLEMENTED`** `[observed: 11_cartridge_switch.json]`

- **No cartridge files, JSON schema, runtime switching, cache invalidation, or `/api/portal-config` endpoint exist.**
- Instead, municipal departments, services, SLAs, queues, radar radii, and P0 hazard desk mappings are **hardcoded Python dictionaries** in `src/jansahayak/rules/ontology.py:28-195` (`DEPARTMENT_ONTOLOGY`, `HAZARD_TO_DESK_MAP`, `_CIVIC_SIGNAL_PATTERNS`).
- **Actual Ontology Shape (`ServicePolicy` & `HazardDeskMapping`) `[src/jansahayak/rules/ontology.py:9-26]`:**
```python
@dataclass(frozen=True)
class ServicePolicy:
    department: str
    service: str
    queue_name: str
    default_sla_hours: int
    radar_radius_m: float

@dataclass(frozen=True)
class HazardDeskMapping:
    hazard_category: str
    desk_queue: str
    department: str
    service: str
    sla_hours: int
    issue_112_warning: bool
```
- **Departments currently defined (`DEPARTMENT_ONTOLOGY`) `[ontology.py:28-108]`:** `Electricity & Streetlighting` (`streetlight_repair` 48h/150m, `high_voltage_hazard` 2h/200m), `Water Supply & Jal Board` (`water_pipeline_leak` 12h/500m), `Public Works & Roads` (`pothole_repair` 72h/250m), `Solid Waste & Sanitation` (`garbage_collection` 24h/300m), `Drainage & Sewerage` (`drain_desilting` 24h/400m), `Fire & Disaster Response` (`fire_or_gas_hazard` 1h/200m), `Disaster & Structural Safety` (`structural_or_manhole_hazard` 2h/200m), `General Municipal Grievance` (`general_civic_complaint` 72h/350m).
- **Frontend config:** `NOT FOUND`. Labels, quick actions, upload limits, location levels, and UI copy do not come from the backend.

---

## 4. Data layer

### PostgreSQL DDL (`db/init.sql:1-106`)
*(Note: SQLite implementation in `src/jansahayak/storage/sqlite_store.py:58-151` mirrors these 8 tables with `TEXT`/`REAL`/`INTEGER` columns and `embedding_json TEXT` instead of `vector(384)` and `GEOGRAPHY`.)*

```sql
-- PostgreSQL + PostGIS + pgvector schema for JanSahayak Civic Grievance Agent
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS master_cases (
    case_id TEXT PRIMARY KEY,
    department TEXT NOT NULL,
    service TEXT NOT NULL,
    issue_summary TEXT NOT NULL,
    urgency TEXT NOT NULL,
    sla_hours INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, IN_PROGRESS, CLOSED, REOPENED_L2
    escalation_level INTEGER NOT NULL DEFAULT 0, -- 0=L0, 1=L1, 2=L2
    ward_or_gp TEXT,
    geom GEOGRAPHY(Point, 4326),
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    embedding vector(384) NOT NULL,
    unique_reporter_count INTEGER NOT NULL DEFAULT 1,
    base_priority DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    priority_score DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    assigned_queue TEXT,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_master_cases_dept_service ON master_cases (department, service);
CREATE INDEX IF NOT EXISTS idx_master_cases_geom ON master_cases USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_master_cases_embedding ON master_cases USING ivfflat (embedding vector_cosine_ops) WITH (lists = 50);

CREATE TABLE IF NOT EXISTS case_citizens (
    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
    citizen_hash TEXT NOT NULL,
    first_reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    report_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (case_id, citizen_hash)
);

CREATE TABLE IF NOT EXISTS p0_incidents (
    p0_master_id TEXT PRIMARY KEY,
    hazard_category TEXT NOT NULL,
    desk_queue TEXT NOT NULL,
    geom GEOGRAPHY(Point, 4326) NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    report_count INTEGER NOT NULL DEFAULT 1,
    citizen_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_p0_incidents_geom ON p0_incidents USING GIST (geom);

CREATE TABLE IF NOT EXISTS dm_audit_feed (
    event_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS triage_corrections (
    correction_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    stage TEXT NOT NULL, -- HITL_TRIAGE | HITL_OPERATOR
    original_json JSONB,
    corrected_json JSONB NOT NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_ledger (
    entry_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    case_id TEXT,
    node_name TEXT NOT NULL,
    action TEXT NOT NULL,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dispatch_events (
    dispatch_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    case_id TEXT NOT NULL,
    queue_name TEXT NOT NULL,
    is_p0 BOOLEAN NOT NULL DEFAULT FALSE,
    receipt_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_threads (
    thread_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    interrupt_type TEXT,
    master_case_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_threads_interrupt ON agent_threads (interrupt_type);
```
- **LangGraph Checkpointer Tables (auto-created by `.setup()`):**
  - SQLite (`SqliteSaver.setup()`): `checkpoints`, `writes` `[src/jansahayak/service.py:44-52]`.
  - Postgres (`PostgresSaver.setup()`): `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, `checkpoint_migrations` (`UNVERIFIED` live) `[src/jansahayak/service.py:29-42]`.

### ER Summary
```mermaid
erDiagram
    master_cases ||--o{ case_citizens : "has corroborators"
    master_cases ||--o{ dm_audit_feed : "recurrence alerts (logical case_id)"
    master_cases ||--o{ dispatch_events : "dispatched receipts (logical case_id)"
    master_cases ||--o{ audit_ledger : "node events (logical case_id)"
    agent_threads }o--o| master_cases : "links master_case_id"
```

### Entity Mapping (Exists vs Missing)
- **Users / Login Phone Storage:** `NOT FOUND`. Only non-reversible `citizen_hash` (64-char hex HMAC-SHA256) is stored in `case_citizens.citizen_hash` and `p0_incidents.citizen_hashes` `[privacy.py:18-21]`.
- **Conversations / Messages:** `NOT FOUND` as dedicated tables; `agent_threads` tracks `thread_id`, `status`, `interrupt_type`, `master_case_id` while `checkpoints` stores serialized LangGraph `AgentState` snapshots.
- **Attachments:** Multipart uploads are saved to local disk under `<UPLOAD_DIR>/<thread_id>/<hex>_<filename>` `[api/app.py:29-36]`, and only `file_path` is recorded inside `raw_payload` in the checkpoint (not in `master_cases`). **There is no static file or media download endpoint.**
- **Tickets / Master Incidents / Embeddings:** Stored together in `master_cases` (vector `embedding vector(384)` with `ivfflat vector_cosine_ops` in Postgres; `embedding_json TEXT` in SQLite). Individual citizen submissions also generate a `TKT-*` ID inside `dispatch_events.receipt_json` `[nodes/dispatch.py:139,162-190]`.
- **Corroborating Reports:** `case_citizens (case_id, citizen_hash, first_reported_at, last_reported_at, report_count)`.
- **P0 Incidents:** `p0_incidents` (`p0_master_id`, `hazard_category`, `desk_queue`, `geom`, `lat`, `lon`, `report_count`, `citizen_hashes`).
- **Review (HITL) Items:** `agent_threads` (`interrupt_type IN ('HITL_TRIAGE','HITL_OPERATOR')`) + `triage_corrections`.
- **SLA / Escalation Records:** Only `sla_hours`, `status`, `escalation_level` columns on `master_cases` (no timer/breach table).
- **Desks / Officers / Routing Matrix:** `NOT FOUND` in DB (hardcoded in `src/jansahayak/rules/ontology.py`).
- **Audit / Event Log:** `audit_ledger` and `dm_audit_feed`.
- **Cartridge Records & PII Vault:** `NOT FOUND`.
- **Seed Data & Migrations:** No seed script and no Alembic/migration tool exist. SQLite creates tables via `CREATE TABLE IF NOT EXISTS` in `SQLiteCaseRepository._init_schema()` `[sqlite_store.py:53-153]`; Postgres relies on Docker entrypoint `db/init.sql` (`docker-compose.yml:15`).

---

## 5. Auth & sessions

**Status: `NOT IMPLEMENTED`** `[src/jansahayak/api/app.py:1-205]`

- **Citizen login, refresh, logout, `/api/me`, JWT/session tokens, consent tracking, phone normalization for auth, rate limiting, account lockout, and CSRF protection:** `NOT FOUND`.
- **CORS (`src/jansahayak/api/app.py:48-54`):**
```python
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
```
  *(Note: `allow_origins=["*"]` with `allow_credentials=True` is invalid for credentialed browser cookies in strict CORS implementations, though no cookies are currently used.)*
- **Officer / Admin Authentication & RBAC:** `NOT FOUND`. `operator_id` on `ManualTriageResumeRequest`, `OperatorHitlResumeRequest`, and `CaseStatusUpdateRequest` is an unauthenticated free-text string `[schemas/payload.py:78,84,97]`.

---

## 6. HTTP/WebSocket API inventory

All 14 routes live in `src/jansahayak/api/app.py`. **No WebSocket or SSE endpoints exist.**
- **Error Envelope:** Standard FastAPI `HTTPException` (`{"detail": "<string>"}`) or `422 Unprocessable Entity` (`{"detail": [...]}`) `[observed: 05_stale_clarifier_reply.json]`. Unhandled exceptions return plain-text `500 Internal Server Error` `[observed: 12_wrong_mime_upload.json]`.
- **Pagination / Idempotency / Request-ID Headers:** `NOT FOUND` (only `?limit=100` integer cap on official list endpoints).
- **Upload Limits (bytes, MIME, file count, audio duration):** **NONE enforced** in `app.py` (`_save_upload` streams arbitrary bytes to disk) `[api/app.py:29-36]` `[observed: 12_wrong_mime_upload.json]`.

### Route Entries

1. **`GET /`** `[api/app.py:56-58]` — `IMPLEMENTED`
   - Auth: `none` (`include_in_schema=False`)
   - Response: `307 Temporary Redirect` -> `Location: /docs` `[observed: prior live test]`

2. **`GET /health`** `[api/app.py:60-70]` — `IMPLEMENTED`
   - Auth: `none`
   - Response 200: `{"status": "ok", "llm_provider": str, "embedding_provider": str, "audio_provider": str, "db_backend": str, "langsmith_enabled": bool, "langsmith_project": str}`
   - Sample: `samples/10_ticket_status_and_cases.json`

3. **`POST /api/v1/citizen/grievances`** `[api/app.py:74-76]` — `IMPLEMENTED`
   - Auth: `none` (accepts `citizen_id` in body)
   - Request (`IntakeRequest`) `[schemas/payload.py:68-70]`:
```python
class IntakeRequest(BaseModel):
    thread_id: str | None = None
    payload: RawPayload

class RawPayload(BaseModel):
    citizen_id: str = Field(..., min_length=1)
    channel: Literal["user_portal", "whatsapp", "voice_ivr", "web", "mobile"] = "user_portal"
    text: str | None = None
    audio: AudioInput | None = None
    vision: list[VisionInput] = Field(default_factory=list)
    location: GeoLocation | None = None
    ward_or_gp: str | None = None
    landmark: str | None = None
    language_hint: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
```
   - Response 200 (returned by `JanSahayakService._inspect_thread`, `service.py:134-149`):
     `{thread_id, status, pending_interrupt, master_case_id, case_action, is_p0_emergency, escalation_level, unique_reporter_count, priority_score, triage_output, modality_conflicts, routing_decision, dispatch_result, audit_log}`
   - Errors: `422` (Pydantic validation failure), `500` (provider/DB error).
   - Samples: `samples/02_text_only_receipt.json`, `samples/04_clarifier_resume.json`, `samples/06_rti_igrs_redirect.json`, `samples/07_duplicate_open_fold.json`

4. **`POST /api/v1/citizen/grievances/upload`** `[api/app.py:78-127]` — `IMPLEMENTED`
   - Auth: `none`
   - Request (`multipart/form-data`):
     `citizen_id: str (Form, required)`, `channel: str = "user_portal"`, `text: str | None = None`, `lat: float | None = None`, `lon: float | None = None`, `ward_or_gp: str | None = None`, `landmark: str | None = None`, `language_hint: str | None = None`, `audio_file: UploadFile | None = None`, `media_files: list[UploadFile] | None = None`.
   - Response 200: Same `_inspect_thread` dict as `POST /api/v1/citizen/grievances`.
   - Errors: `422` (missing `citizen_id`), `500` (if uploaded file is invalid image/audio when sent to VLM/Whisper).
   - Samples: `samples/03_voice_photo_hindi.json`, `samples/12_wrong_mime_upload.json`

5. **`POST /api/v1/citizen/grievances/{thread_id}/clarify`** `[api/app.py:129-134]` — `IMPLEMENTED`
   - Auth: `none`
   - Request (`ClarifyResumeRequest`) `[schemas/payload.py:56-65,73-74]`:
```python
class DeltaPayload(BaseModel):
    text: str | None = None
    audio: AudioInput | None = None
    vision: list[VisionInput] = Field(default_factory=list)
    location: GeoLocation | None = None
    ward_or_gp: str | None = None
    landmark: str | None = None
    conflict_explanation: str | None = None

class ClarifyResumeRequest(BaseModel):
    reply: DeltaPayload
```
   - Response 200: Same `_inspect_thread` dict.
   - Errors: `409` (`{"detail": "Thread ... is not awaiting ACTIVE_CLARIFICATION (status=...)"}`), `422`.
   - Samples: `samples/04_clarifier_resume.json`, `samples/05_stale_clarifier_reply.json`

6. **`GET /api/v1/citizen/grievances/{thread_id}`** `[api/app.py:136-141]` — `IMPLEMENTED`
   - Auth: `none`
   - Response 200: Same `_inspect_thread` dict.
   - Errors: `404` (`{"detail": "Thread {thread_id} not found"}`).
   - Sample: `samples/10_ticket_status_and_cases.json`

7. **`GET /api/v1/official/hitl/queue`** `[api/app.py:145-148]` — `IMPLEMENTED`
   - Auth: `none` (no officer auth)
   - Response 200: `{"count": int, "items": [{"thread_id": str, "interrupt_type": "HITL_TRIAGE"|"HITL_OPERATOR", "interrupt": dict, "master_case_id": str|null}]}`
   - Sample: `samples/09_hitl_operator.json`

8. **`POST /api/v1/official/hitl/{thread_id}/triage`** `[api/app.py:150-155]` — `IMPLEMENTED` (unit-tested in `pytest`; `UNVERIFIED` via live curl since GPT-4o-mini produced valid JSON)
   - Auth: `none`
   - Request (`ManualTriageResumeRequest`) `[schemas/payload.py:77-80]`:
```python
class ManualTriageResumeRequest(BaseModel):
    operator_id: str = Field(..., min_length=1)
    triage_json: dict[str, Any]
    notes: str | None = None
```
   - Response 200: Same `_inspect_thread` dict.
   - Errors: `400` (`ValueError` if not awaiting `HITL_TRIAGE` or `TriageOutput` `ValidationError`).

9. **`POST /api/v1/official/hitl/{thread_id}/resolve`** `[api/app.py:157-162]` — `IMPLEMENTED`
   - Auth: `none`
   - Request (`OperatorHitlResumeRequest`) `[schemas/payload.py:83-92]`:
```python
class OperatorHitlResumeRequest(BaseModel):
    operator_id: str = Field(..., min_length=1)
    action: Literal["confirm", "override"] = "confirm"
    department: str | None = None
    service: str | None = None
    urgency: Literal["P0", "P1", "P2", "P3"] | None = None
    sla_hours: int | None = Field(default=None, ge=1, le=720)
    ward_or_gp: str | None = None
    resolve_conflict: bool = True
    notes: str | None = None
```
   - Response 200: Same `_inspect_thread` dict.
   - Errors: `409` (`ValueError` if not awaiting `HITL_OPERATOR`).
   - Sample: `samples/09_hitl_operator.json`

10. **`GET /api/v1/official/cases`** `[api/app.py:164-168]` — `IMPLEMENTED`
    - Auth: `none`; Query param: `limit: int = 100`
    - Response 200: `{"cases": list[CaseDict], "p0_incidents": list[P0Dict]}` (ordered by `priority_score DESC, updated_at DESC`)
    - Sample: `samples/10_ticket_status_and_cases.json`

11. **`GET /api/v1/official/cases/{case_id}`** `[api/app.py:170-175]` — `IMPLEMENTED`
    - Auth: `none`
    - Response 200: Single `CaseDict`
    - Errors: `404` (`{"detail": "Case {case_id} not found"}`)
    - Sample: `samples/10_ticket_status_and_cases.json`

12. **`POST /api/v1/official/cases/{case_id}/status`** `[api/app.py:177-187]` — `IMPLEMENTED`
    - Auth: `none`
    - Request (`CaseStatusUpdateRequest`) `[schemas/payload.py:95-98]`:
```python
class CaseStatusUpdateRequest(BaseModel):
    status: Literal["OPEN", "IN_PROGRESS", "CLOSED", "REOPENED_L2"]
    operator_id: str = "official"
    resolution_notes: str | None = None
```
    - Response 200: Updated `CaseDict`. Errors: `404`.
    - Sample: `samples/08_fake_closure_reopen.json`

13. **`GET /api/v1/official/audit-feed`** `[api/app.py:189-195]` — `IMPLEMENTED`
    - Auth: `none`; Query param: `limit: int = 100`
    - Response 200: `{"dm_audit_feed": [...], "triage_corrections": [...], "audit_ledger": [...]}`
    - Sample: `samples/08_fake_closure_reopen.json`

14. **`GET /api/v1/official/dashboard`** `[api/app.py:197-199]` — `IMPLEMENTED`
    - Auth: `none`
    - Response 200: `{"total_master_cases": int, "active_master_cases": int, "reopened_l2_cases": int, "p0_incidents": int, "total_dispatches": int, "by_department": dict[str, int], "by_urgency": dict[str, int]}`
    - Sample: `samples/10_ticket_status_and_cases.json`

---

## 7. Conversation & messaging protocol

- **Conversation / Message Model:** `NOT FOUND` as separate entities. Each submission initializes or resumes a LangGraph `thread_id` (`THR-<12-hex>`). There is no message history endpoint; `_inspect_thread` returns the latest aggregate snapshot + `audit_log` list `[service.py:134-149]`.
- **Multipart Send Contract (`POST /api/v1/citizen/grievances/upload`):**
  - Accepts flat Form fields (`citizen_id`, `channel`, `text`, `lat`, `lon`, `ward_or_gp`, `landmark`, `language_hint`) + `audio_file` + `media_files` `[api/app.py:78-90]`.
  - **Does NOT parse a `meta` JSON field** (`client_msg_id`, `locale`, `app_version`, `exif_gps`, `device_geo`, `reply_to_message_id`, `interrupt_id`, `clarifier_slot` do not exist here).
- **Sync vs Later:** Everything runs synchronously inside the POST request; nothing arrives asynchronously later unless an officer later resolves a `HITL_*` item (which updates the thread state for subsequent `GET /api/v1/citizen/grievances/{thread_id}` polls).
- **Realtime Channel (SSE / WebSocket):** `NOT IMPLEMENTED`. Clients must poll `GET /api/v1/citizen/grievances/{thread_id}` when paused on HITL.
- **Agent Output Shapes Emitted:**
  - `pending_interrupt` when paused (`ACTIVE_CLARIFICATION`, `HITL_TRIAGE`, or `HITL_OPERATOR`).
  - `dispatch_result` (`DispatchReceipt`) when `"TICKETED"`.
  - No `pipeline_progress`, `text`, `image`, `audio`, `redirect`, `status_update`, `review_pending`, or `error` message-part union exists.
- **Media Storage & Serving:** Uploaded files are written to `./data/uploads/<thread_id>/<6hex>_<filename>` `[api/app.py:29-36]`; **no HTTP route serves uploaded files back**, and **no TTS audio reply** is generated.
- **EXIF / GPS Precedence:**
  - Read server-side via Pillow `extract_exif_gps` `[media.py:37-80]`.
  - In `cross_modal_fusion` (`nodes/fusion.py:48-50`), `claimed_location = delta.location or prev_canonical.location or raw.location`, and `effective_location = claimed_location or exif_location`. If both `claimed_location` and `exif_location` exist and `haversine_meters(...) > 1000.0`, `location_exif_mismatch` conflict is raised `[fusion.py:87-102]`.
- **Language Handling:**
  - `detect_language()` checks Unicode character ranges for `hi` (Devanagari), `bn`, `ta`, `te`, `kn`, else `en` (or uses `language_hint`) `[privacy.py:55-74]`.
  - Prompts in `active_clarification` and `citizen_message` in `dispatch_analytics` are hardcoded English strings `[emergency.py:101-111]` `[dispatch.py:141-160]`.

---

## 8. Ticket / incident model as exposed

### Real Ticket / Thread Envelope (`samples/02_text_only_receipt.json:19-75`)
```json
{
  "thread_id": "THR-B5E1F9C56039",
  "status": "TICKETED",
  "pending_interrupt": null,
  "master_case_id": "JS-2E27BD5FA6",
  "case_action": "NEW_CASE",
  "is_p0_emergency": false,
  "escalation_level": 0,
  "unique_reporter_count": 1,
  "priority_score": 5.0,
  "triage_output": {
    "service": "garbage_collection",
    "department": "Solid Waste & Sanitation",
    "urgency": "P1",
    "sla_hours": 24,
    "confidence": 0.9,
    "jurisdiction_clear": true,
    "ward_or_gp": "Ward-4",
    "issue_summary": "Garbage pile overflowing near Ward 4 Gandhi Chowk for 3 days.",
    "rationale": "The issue involves an overflowing garbage pile, which poses health and sanitation risks. Given that it has persisted for 3 days, it requires prompt attention to prevent further issues."
  },
  "modality_conflicts": [],
  "routing_decision": {
    "queue_name": "QUEUE_SWM_SANITATION",
    "department": "Solid Waste & Sanitation",
    "service": "garbage_collection",
    "urgency": "P1",
    "sla_hours": 24,
    "is_p0_emergency": false,
    "escalation_level": 0,
    "policy_tags": ["NEW_MASTER_CASE"],
    "master_case_id": "JS-2E27BD5FA6"
  },
  "dispatch_result": {
    "dispatch_id": "DSP-1A6227645F",
    "ticket_id": "TKT-3F061D78",
    "master_case_id": "JS-2E27BD5FA6",
    "queue_name": "QUEUE_SWM_SANITATION",
    "is_p0_emergency": false,
    "escalation_level": 0,
    "citizen_message": "Grievance TKT-3F061D78 registered as Master Case JS-2E27BD5FA6. Assigned to QUEUE_SWM_SANITATION with SLA 24h.",
    "emergency_112_warning": false,
    "unique_reporter_count": 1,
    "priority_score": 5.0,
    "dashboard_updated": true,
    "metadata": {
      "department": "Solid Waste & Sanitation",
      "service": "garbage_collection",
      "urgency": "P1",
      "policy_tags": ["NEW_MASTER_CASE"],
      "case_action": "NEW_CASE"
    }
  }
}
```
- **ID Formats:** `thread_id` (`THR-<12hex>`), `case_id` (`JS-<10hex>`), `p0_master_id` (`P0-<10hex>`), `ticket_id` (`TKT-<8hex>`), `dispatch_id` (`DSP-<10hex>`), `event_id` (`DMA-<10hex>`), `entry_id` (`AUD-<10hex>`), `correction_id` (`CORR-<10hex>`).
- **Status Lifecycles:**
  - Thread status (`_inspect_thread`): `PROCESSING` -> `INTERRUPTED_ACTIVE_CLARIFICATION` / `INTERRUPTED_HITL_TRIAGE` / `INTERRUPTED_HITL_OPERATOR` -> `TICKETED` `[service.py:118-124]`.
  - Master case status (`master_cases.status`): `OPEN`, `IN_PROGRESS`, `CLOSED`, `REOPENED_L2` `[schemas/payload.py:96]`.
- **SLA & Escalation:** `sla_hours` is stored in integer **hours** (`1`–`720`). **No background timer/cron advances escalation levels on SLA expiry**; `escalation_level=2` only triggers on `P0_FAST_PATH` or `FAKE_CLOSURE` `[nodes/emergency.py:64]` `[storage/sqlite_store.py:365]`.
- **Duplicate Folding & Fake-Closure Queries:**
  - Postgres (`postgres_store.py:109-142`): filters `department = %s AND service = %s`, `COALESCE(closed_at, created_at) >= NOW() - (%s || ' days')::interval`, `ST_DWithin(geom, ..., radius_m)` (or `LOWER(ward_or_gp) = LOWER(%s)` if no GPS), orders by `1 - (embedding <=> %s::vector) DESC`.
  - SQLite (`sqlite_store.py:221-285`): loads rows for `(department, service)`, filters `window_days=30` & `haversine_meters <= radius_m` (or case-insensitive `ward_or_gp`) in Python, computes NumPy `cosine_similarity`.
  - Thresholds: `>= 0.85` active GPS (`0.90` active no-GPS) -> `ACTIVE_MATCH` (`FOLD`, capped log boost `base_priority + min(5.0, 1.5 * log1p(unique_count - 1))`); `>= 0.85` `CLOSED` -> `CLOSED_RECURRENCE` (`FAKE_CLOSURE`, reopen `REOPENED_L2`, `escalation_level=2`, insert `dm_audit_feed`).

---

## 9. OFFICIAL PORTAL READINESS

| # | Capability | Status | Existing Endpoint(s) | Tables / Logic | Gaps |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Officer login, roles, geo/dept scoping | `NOT IMPLEMENTED` | None | None | No users/roles table, no JWT/session auth, no dept/ward filtering |
| 2 | District/state rollup metrics | `PARTIAL` | `GET /api/v1/official/dashboard` | `master_cases`, `p0_incidents`, `dispatch_events` | Only global totals + `by_department` + `by_urgency`; missing raw vs master ratio, backlog %, SLA breach %, top recurring issue, time-window/geo filters |
| 3 | Spike detection | `NOT IMPLEMENTED` | None | `master_cases` has `created_at` & `unique_reporter_count` | No Z-score or baseline calculation anywhere |
| 4 | Master incident list & detail | `PARTIAL` | `GET /api/v1/official/cases`, `GET /api/v1/official/cases/{case_id}` | `master_cases`, `p0_incidents` | No `status`/`department`/`ward` query filters, no cursor/offset pagination, does not join `case_citizens`, uploaded media paths, or `audit_ledger` |
| 5 | Fake-closure / recurrence feed | `PARTIAL` | `GET /api/v1/official/audit-feed` | `dm_audit_feed` | Read-only feed; **no acknowledge/resolve columns or endpoints** on `dm_audit_feed` |
| 6 | HITL review queue | `IMPLEMENTED` | `GET /api/v1/official/hitl/queue`, `POST .../hitl/{tid}/triage`, `POST .../hitl/{tid}/resolve` | `agent_threads`, LangGraph checkpoints, `triage_corrections` | Works end-to-end; lacks pagination and officer auth |
| 7 | Desk/officer assignment & actions | `PARTIAL` | `POST /api/v1/official/cases/{case_id}/status` | `master_cases` (`assigned_queue`, `status`), `ontology.py` | No officer/assignee ID column on `master_cases`, no reassignment endpoint, no closing-proof upload requirement, no officer comment/note endpoint (only `resolution_notes` in audit log) |
| 8 | Escalation timers & overdue lists | `NOT IMPLEMENTED` | None | `master_cases.sla_hours`, `created_at` | Data exists to compute `NOW() > created_at + sla_hours`, but no timer worker or overdue query/endpoint exists |
| 9 | Cartridge administration | `NOT IMPLEMENTED` | None | None (`ontology.py` is static code) | No cartridge DB table or admin endpoints |
| 10 | Maps / geo | `PARTIAL` | `GET /api/v1/official/cases` (`lat`, `lon`, `ward_or_gp`) | `master_cases`, `p0_incidents` | Point coordinates stored; **no district/block boundary polygons** and no geo bounding-box query endpoint |
| 11 | Realtime updates for officers | `NOT IMPLEMENTED` | None | None | Polling only |
| 12 | Audit log & CSV/PDF export | `PARTIAL` | `GET /api/v1/official/audit-feed` | `audit_ledger` | JSON feed exists; **no CSV/PDF export** |
| 13 | Citizen notifications on officer actions | `NOT IMPLEMENTED` | None | None | No SMS/WhatsApp/Sandes/in-app notification sender |

### Minimum Viable Official-Portal API
- `EXISTS`: `GET /api/v1/official/dashboard`, `GET /api/v1/official/cases`, `GET /api/v1/official/cases/{case_id}`, `POST /api/v1/official/cases/{case_id}/status`, `GET /api/v1/official/hitl/queue`, `POST /api/v1/official/hitl/{thread_id}/triage`, `POST /api/v1/official/hitl/{thread_id}/resolve`, `GET /api/v1/official/audit-feed`
- `DATA EXISTS BUT NO ENDPOINT`:
  - `PROPOSAL`: `GET /api/v1/official/cases?department=&status=&ward=&offset=&limit=` (filtering & pagination on `master_cases`)
  - `PROPOSAL`: `GET /api/v1/official/cases/{case_id}/history` (joining `audit_ledger` + `case_citizens` + `dispatch_events`)
  - `PROPOSAL`: `GET /api/v1/official/cases/overdue` (computing `created_at + sla_hours` vs `NOW()`)
  - `PROPOSAL`: `POST /api/v1/official/audit-feed/{event_id}/ack` (requires `acknowledged_by`/`resolved_at` columns on `dm_audit_feed`)
- `MISSING`:
  - `PROPOSAL`: `POST /api/v1/official/auth/login` + RBAC dependency (officer users & roles table)
  - `PROPOSAL`: `POST /api/v1/official/cases/{case_id}/assign` & `/close-with-proof`
  - `PROPOSAL`: `GET /api/v1/official/metrics/spikes` & `/export` (CSV)

---

## 10. Non-functional facts

- **Measured Live Latencies** (`docs/handoff/benchmark_latencies.json`, `10` text-only + `10` voice+photo runs against `gpt-4o-mini` + `paraphrase-multilingual-MiniLM-L12-v2` + `openai/whisper-small` on CPU + SQLite):
  - **Text-only (`10` runs):** `[32.403, 3.193, 3.188, 3.273, 2.976, 3.504, 3.009, 3.101, 3.463, 3.428]`s -> **p50 = `3.233s`**, **p95 = `32.403s`** (cold model load on run 1; warm runs `2.98s`–`3.50s`).
  - **Voice + photo (`10` runs, 0.5s WAV + 64x64 EXIF JPEG):** `[15.896, 9.432, 8.96, 8.895, 8.904, 8.98, 9.03, 8.965, 8.842, 8.908]`s -> **p50 = `8.963s`**, **p95 = `15.896s`** (warm Whisper CPU + VLM runs `8.84s`–`9.43s`).
- **Model Calls per Submission:**
  - Text-only: `1` LLM triage call (+ up to `2` retries on schema error) + `1` embedding call.
  - Voice + photo: `+1` Whisper/Bhashini ASR call + `+1` VLM call (skipped if P0 fast-path triggers before triage).
- **Rate Limits / Timeouts:** No inbound API rate limiting. Outbound `httpx.post` timeouts: `60s` for LLM/VLM/Bhashini inference, `30s` for ULCA/embeddings `[providers.py:226,289,382,476,537]`.
- **PII & Logging:**
  - `citizen_id` is hashed via `HMAC-SHA256` in `privacy_router` (`raw["citizen_id"] = "[HASHED]"`) `[nodes/router.py:27-29]`.
  - Regex `mask_pii()` redacts UPI, email, Aadhaar (12-digit), Indian phone (`+91`/10-digit), PAN, and `"my name is ..."`/`"i am ..."`/`"naam ..."` `[privacy.py:10-52]`.
  - LangSmith `civic_text_normalizer` span strips raw `text` via `redact_raw_text_input` `[observability.py:34-40]`.
  - **Gap:** `raw_payload["text"]` inside LangGraph `checkpoints` is *not* cleared after `text_normalizer` runs, so unmasked text still exists inside the checkpoint blob in SQLite/Postgres!
- **Background Jobs:** None.
- **Observability:** LangSmith `@traceable` on provider adapters + LangGraph run metadata (`thread_id`, providers) + `audit_ledger` DB table + Uvicorn access logs.
- **Test Coverage:** `20 passed` via `python -m pytest -v` `[tests/test_api.py, test_observability.py, test_privacy_and_media.py, test_workflow_flows.py]`. Note: `tests/conftest.py` stubs external HTTP (`httpx.post`), `WhisperAudioAdapter._transcribe`, and uses `LocalTestEmbeddingAdapter`.
- **Docker / Deploy:** `docker-compose.yml` + `db/Dockerfile.postgres` (`pgvector/pgvector:pg16` + `postgresql-16-postgis-3`) + `db/init.sql` (`Postgres` + `Ollama` containers). No `Dockerfile` exists for the FastAPI app itself.

---

## 11. Known bugs, TODOs, hacks, and risks

1. **TODO/FIXME comments:** `0` matches found across `src/`, `db/`, and `tests/` `[observed: Select-String]`.
2. **Real Bug Found — VLM `"null"` string triggers false `issue_mismatch` (`nodes/fusion.py:74-77`):**
   - Observed in `samples/03_voice_photo_hindi.json:31`: `gpt-4o-mini` returned `"detected_issue": "null"` (string), and `distinct_issues = {s for s in (...) if s}` treated `"null"` as a valid issue, falsely firing `ACTIVE_CLARIFICATION` with `['null', 'water_pipeline_leak']`!
3. **Real Bug Found — No Upload MIME / Size Validation (`api/app.py:29-36, 104-113`):**
   - Sending `bad.txt` (`text/plain`) as `media_files` saves it to disk, sends base64 text to OpenAI VLM as `data:image/jpeg;base64,...`, and crashes with unhandled `httpx.HTTPStatusError` -> **HTTP `500 Internal Server Error`** `[observed: 12_wrong_mime_upload.json]`.
4. **Real Bug / Gap — Unmasked `raw_payload.text` persisted in LangGraph Checkpoints (`nodes/router.py:28-29`):**
   - `raw["citizen_id"]` is redacted to `"[HASHED]"`, but `raw["text"]` is never scrubbed after `text_normalizer` runs, leaving raw PII in the `checkpoints` table.
5. **Real Bug / Fragility — `AudioInput` / `VisionInput` `file_path` accepted in JSON (`schemas/payload.py:16-39`):**
   - `POST /api/v1/citizen/grievances` allows arbitrary server-local `file_path` strings, risking path-traversal reads if exposed publicly without auth.
6. **Concurrency / Race Risks:**
   - `SQLiteCaseRepository` shares one `sqlite3.Connection` guarded by `threading.RLock`, and `SqliteSaver` shares another `sqlite3.Connection` (`check_same_thread=False`). Under concurrent multi-worker Uvicorn (`--workers > 1`), `SqliteSaver` / SQLite will hit `database is locked` or split-brain without Postgres.
   - Rapid duplicate citizen submits (same `thread_id` or same text within milliseconds) have no `Idempotency-Key` guard.
   - `CORS` uses `allow_origins=["*"]` + `allow_credentials=True` (`api/app.py:49-51`) and zero auth on `/api/v1/official/*`.
7. **Sync LLM/Whisper Blocking:** All calls are synchronous; cold start of `paraphrase-multilingual-MiniLM-L12-v2` took `32.4s` and `openai/whisper-small` took `15.9s`–`144s` (on download), which can trip frontend HTTP timeouts (`30s`).
8. **Silent Fallback in `ontology.py:222-235`:** If the LLM outputs an unlisted `department`, `get_service_policy` invents `QUEUE_<DEPT>`, bypassing canonical department queues.
9. **Empty-`PII` Edge Case in `privacy.py:15`:** `_NAME_PREFIX_RE` only redacts English `"my name is ..."` / `"i am ..."` / `"naam ..."` in title-case; regional-script names or lowercase names are not redacted.

---

## 12. Sample payload pack

All 12 sample files are saved under `docs/handoff/samples/`:

| # | File | Outcome / Notes |
| :--- | :--- | :--- |
| 1 | `docs/handoff/samples/01_login.json` | `404 Not Found` (`POST /api/auth/login` — `NOT IMPLEMENTED`) |
| 2 | `docs/handoff/samples/02_text_only_receipt.json` | `200 TICKETED` (`JS-2E27BD5FA6`, PII count=2, `QUEUE_SWM_SANITATION`) |
| 3 | `docs/handoff/samples/03_voice_photo_hindi.json` | `200 INTERRUPTED_ACTIVE_CLARIFICATION` (Whisper + VLM + EXIF ran; hit `"null"` VLM bug) |
| 4 | `docs/handoff/samples/04_clarifier_resume.json` | Turn 1 `INTERRUPTED_ACTIVE_CLARIFICATION` -> Turn 2 `TICKETED` (`JS-D17E3B7C32`) |
| 5 | `docs/handoff/samples/05_stale_clarifier_reply.json` | `409 Conflict` on repeat `/clarify` |
| 6 | `docs/handoff/samples/06_rti_igrs_redirect.json` | `200 TICKETED` as `General Municipal Grievance` (IGRS pre-filter `NOT IMPLEMENTED`) |
| 7 | `docs/handoff/samples/07_duplicate_open_fold.json` | `200 TICKETED`, `case_action: "FOLD"`, `unique_reporter_count: 2`, `similarity: 0.9546` |
| 8 | `docs/handoff/samples/08_fake_closure_reopen.json` | Official `CLOSED` -> Citizen recurrence -> `FAKE_CLOSURE`, `escalation_level: 2`, `dm_audit_feed` alert |
| 9 | `docs/handoff/samples/09_hitl_operator.json` | EXIF mismatch -> Clarifier -> `HITL_OPERATOR` -> `/official/hitl/queue` -> `/resolve` -> `TICKETED` |
| 10 | `docs/handoff/samples/10_ticket_status_and_cases.json` | Real `/health`, `/citizen/grievances/{tid}`, `/official/cases`, `/official/cases/{cid}`, `/official/dashboard` |
| 11 | `docs/handoff/samples/11_cartridge_switch.json` | `404 Not Found` (`GET /api/portal-config` — `NOT IMPLEMENTED`) |
| 12 | `docs/handoff/samples/12_wrong_mime_upload.json` | `500 Internal Server Error` on `bad.txt` (`text/plain`) upload (no upload validation) |

Also captured: `docs/handoff/openapi.json` and `docs/handoff/benchmark_latencies.json`.

---

## 13. GAP ANALYSIS vs the Citizen Frontend contract

| Frontend Expects | Backend Actually Has | Delta | Severity | Recommended Side | Effort |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST /api/auth/login`, `/refresh`, `/logout`, `GET/PATCH /api/me` (cookies, `{user_id, is_new_user}`, `401`/`429`) | **None** (no auth, no user DB, only `citizen_id` string in intake payload) | Auth & user profile system completely absent | **blocker** | Backend (or BFF-managed auth + pass `user_id` as `citizen_id`) | M–L |
| `GET /api/portal-config` (labels, `quickActions`, `uploadLimits`, `location.levels`, `cartridgeId`, `auth`) | **None** (static `ontology.py`, `404` on `/api/portal-config`) | No portal-config endpoint or cartridge system | **blocker** | Backend (add read endpoint) or static JSON in Next.js BFF | S–M |
| `GET /api/geo/{levelId}?parent_id=` | **None** | No geo hierarchy / LGD master data | **blocker** | Backend or Next.js BFF static geo dataset | M |
| `GET/POST /api/conversations`, `GET /api/conversations/{id}/messages?cursor=` | Only `POST /api/v1/citizen/grievances` & `GET /api/v1/citizen/grievances/{thread_id}` | No conversation list, no message array, no cursor pagination | **blocker** | Backend (add `conversations`/`messages` tables) or store chat history in BFF | M–L |
| `POST /api/conversations/{id}/messages` (`multipart: text?, audio?, images[], meta JSON`, `Idempotency-Key`) | `POST /api/v1/citizen/grievances/upload` (flat Form fields) OR `POST .../clarify` (JSON only) | Two separate endpoints; `upload` lacks `meta` JSON & `Idempotency-Key`; `/clarify` does not accept multipart files! | **blocker** | Both: BFF maps fields; Backend should add `Idempotency-Key` & multipart `/clarify` | M |
| `409 INTERRUPT_ALREADY_RESOLVED` on stale clarifier | `409 {"detail": "Thread ... is not awaiting ACTIVE_CLARIFICATION..."}` | Status `409` matches, error envelope differs (`detail` vs `{code, message_key}`) | **adapt in BFF** | Frontend BFF error mapper | S |
| `GET /api/conversations/{id}/events` (SSE: `message`, `pipeline_step`, `status_update`, `error`, `trace`) | **None** (sync HTTP response with full `audit_log` + polling `GET .../grievances/{tid}`) | No SSE stream | **adapt in BFF** (or **blocker** if streaming required) | Backend (add `StreamingResponse` / `graph.stream`) or BFF synthesizes SSE from sync response | M |
| `GET /api/tickets?status=&cursor=` | **None** for citizens (`GET /api/v1/official/cases` returns all cases globally without citizen filter) | Citizen cannot list their own tickets | **blocker** | Backend (filter `case_citizens` by `citizen_hash`) | S–M |
| `GET /api/tickets/{trackingId}` (`{trackingId, masterIncidentId, primaryDepartment{id,label}, secondaryDepartments, eta{value,unit}, escalation{...}, timeline[...]}`) | `GET /api/v1/citizen/grievances/{thread_id}` returns `{thread_id, master_case_id, triage_output, routing_decision, dispatch_result, audit_log}` | Lookup is by `thread_id` (not `TKT-*`); SLA is `sla_hours` int; no `secondaryDepartments` or `escalation.steps` | **adapt in BFF** | Frontend BFF mapper + Backend ticket-ID lookup | S–M |
| Error envelope `{code, message_key, retry_after_s?, field_errors?}` | FastAPI `{"detail": ...}` or plain `"Internal Server Error"` | Different JSON shape | **adapt in BFF** | Frontend BFF error normalizer | S |
| Message part `text{text,lang?,audioUrl?}` | `dispatch_result.citizen_message` (English string, **no `audioUrl` / TTS**) | No TTS audio generation | **cosmetic** (drop `audioUrl`) or **blocker** if voice-back required | Frontend BFF (omit `audioUrl`) | S |
| Message part `image{url,width?,height?}`, `audio{url,durationMs,transcript?}` | Saved locally at `file_path`, **no public/signed media URL** | Client cannot fetch uploaded files from backend | **adapt in BFF** | Frontend holds local preview / BFF object storage | M |
| Message part `pipeline_progress{steps[...]}` | `audit_log` array emitted at end of sync call | Step names differ (`privacy_router`, etc.), not streamed | **adapt in BFF** | Frontend BFF maps `audit_log` -> `steps` | S |
| Message part `clarifier{interruptId,slot,question,quickReplies?,answered?,audioUrl?}` | `pending_interrupt{interrupt_type:"ACTIVE_CLARIFICATION", thread_id, prompt, missing_slots[], unresolved_conflicts[]}` | Uses `thread_id` (no `interruptId`), `missing_slots` array, no `quickReplies` or `audioUrl` | **adapt in BFF** | Frontend BFF maps `thread_id` + `missing_slots[0]` | S |
| Message part `ticket_receipt{..., folded?, audioUrl?}` | `dispatch_result` + `case_action` (`"FOLD"` -> `folded: true`) | Field names differ (`ticket_id`, `unique_reporter_count`) | **adapt in BFF** | Frontend BFF mapper | S |
| Message part `redirect{code,title,body,cta?}` (IGRS/RTI) | **None** | Backend never emits redirect | **blocker** (feature missing) | Backend (add IGRS/RTI pre-filter node) | M |
| Message part `status_update`, `review_pending`, `error` | `status` (`INTERRUPTED_HITL_*` -> `review_pending`), `escalation_level` | Shape differs; no `error` kind envelope | **adapt in BFF** | Frontend BFF mapper | S |

### Backend Capabilities the Frontend Does NOT Know About
1. **P0 Emergency Fast-Path & `emergency_112_warning: true`** (`dispatch_result.emergency_112_warning`, `p0_master_id` `P0-*`, 200m/2h spatial dedup).
2. **Cross-Modal Conflict Detection (`modality_conflicts`)** (`issue_mismatch`, `location_exif_mismatch` with meter distance).
3. **Fake-Closure L2 Auto-Reopen (`case_action: "FAKE_CLOSURE"`, `escalation_level: 2`)** surfaced to citizens in `citizen_message`.
4. **Priority Score (`priority_score`)** with logarithmic corroboration boost.
5. **Video Upload Support (`media_files` `.mp4/.mov/.avi/.mkv/.webm`)** via OpenCV keyframe extraction.

### Frontend Assumptions the Backend Cannot Satisfy Today
1. Cookie/JWT Citizen Authentication, `/api/me`, and per-citizen `GET /api/tickets`.
2. Dynamic `GET /api/portal-config` and `GET /api/geo/{levelId}`.
3. Streaming SSE (`GET /api/conversations/{id}/events`) and TTS `audioUrl` on agent messages.
4. Serving uploaded image/audio URLs back to the browser (`image.url`, `audio.url`).
5. RTI/IGRS redirect (`kind: "redirect"`).
6. Multipart clarifier replies (uploading a follow-up photo/audio on Turn 2 via `/clarify` currently only accepts JSON `DeltaPayload` with `audio_b64`/`image_b64`).

---

## 14. Two ready-to-paste briefs

### 14A. Backend Integration Brief for the Citizen Frontend

```markdown
# JanSahayak Backend Integration Brief (Citizen Portal BFF)

## 1. Runtime & Base URL
- Base URL: `http://localhost:8000` (or deployed HTTPS URL; OpenAPI at `/openapi.json`).
- CORS is open (`allow_origins=["*"]`). All endpoints return synchronous JSON (no SSE/WebSocket).
- Latency expectations: text-only p50 = `3.23s` (cold start up to `32.4s`); voice+photo p50 = `8.96s`. Set BFF HTTP timeouts to `>= 60s` (`120s` for voice+photo).

## 2. Auth & Persistence Reality
- This backend has **NO `/api/auth/*`, `/api/me`, `/api/portal-config`, `/api/geo/*`, or `/api/tickets` list endpoints**.
- Keep Citizen login/session/profile and conversation message history in your Next.js BFF (or auth DB), and pass the authenticated user's stable ID/phone as `citizen_id` (backend hashes it with HMAC-SHA256 immediately).

## 3. Endpoint Mapping (Next.js BFF -> Backend)
1. `POST /api/conversations/{id}/messages` (Initial Turn 1):
   - If files attached: call `POST /api/v1/citizen/grievances/upload` (`multipart/form-data` with `citizen_id`, `channel="user_portal"`, `text`, `lat`, `lon`, `ward_or_gp`, `landmark`, `language_hint`, `audio_file`, `media_files`).
     **Important:** Validate MIME types (`image/jpeg`, `image/png`, `audio/wav`, `audio/mp3`, `video/mp4`) and max bytes in the BFF *before* forwarding—the backend crashes with HTTP `500` on invalid image bytes.
   - If text/JSON only: call `POST /api/v1/citizen/grievances` with `{ "payload": { citizen_id, channel: "user_portal", text, location: {lat, lon, source:"device_gps"}, ward_or_gp, landmark, language_hint } }`.
2. `POST /api/conversations/{id}/messages` (Clarifier Turn 2 when `interrupt_id` / `thread_id` is active):
   - Call `POST /api/v1/citizen/grievances/{thread_id}/clarify` with JSON `{ "reply": { text?, location?, ward_or_gp?, landmark?, conflict_explanation?, audio?: {audio_b64, mime_type}, vision?: [{image_b64, media_type}] } }`.
   - Store `thread_id` (`THR-...`) as the backend conversation key. Max 1 clarifier turn is allowed.
   - Stale/duplicate clarifier returns HTTP `409` (`{"detail": "..."}`) -> map to `{ code: "INTERRUPT_ALREADY_RESOLVED" }`.
3. `GET /api/tickets/{trackingId}` / Status Poll:
   - Poll `GET /api/v1/citizen/grievances/{thread_id}` (note: lookup key is `thread_id`, not `TKT-*`).

## 4. Exact Response -> Frontend Message-Part Mapper Changes
- If `status === "INTERRUPTED_ACTIVE_CLARIFICATION"`:
  Emit `clarifier`: `{ kind: "clarifier", interruptId: res.thread_id, slot: res.pending_interrupt.missing_slots[0] ?? "conflict", question: res.pending_interrupt.prompt }`. (Omit `audioUrl`—no TTS exists.)
- If `status === "INTERRUPTED_HITL_TRIAGE"` or `"INTERRUPTED_HITL_OPERATOR"`:
  Emit `review_pending`: `{ kind: "review_pending", note: "Pending officer review" }`. Poll `GET /api/v1/citizen/grievances/{thread_id}` until `"TICKETED"`.
- If `status === "TICKETED"`:
  1) Map `res.audit_log` -> `pipeline_progress` steps.
  2) Emit `ticket_receipt` from `res.dispatch_result`:
     - `trackingId`: `dispatch_result.ticket_id` (`TKT-*`)
     - `masterIncidentId`: `dispatch_result.master_case_id` (`JS-*` or `P0-*`)
     - `primaryDepartment`: `{ id: routing_decision.queue_name, label: routing_decision.department }`
     - `eta`: `{ value: routing_decision.sla_hours, unit: "hours" }`
     - `corroboratingCitizens`: `dispatch_result.unique_reporter_count`
     - `folded`: `res.case_action === "FOLD"`
     - `status`: `res.case_action === "FAKE_CLOSURE" ? "REOPENED_L2" : "OPEN"`
  3) **Check `dispatch_result.emergency_112_warning === true`**: display a prominent P0 112 emergency banner with `dispatch_result.citizen_message`.
- SSE simulation: Because backend has no SSE endpoint, emit synthetic `pipeline_step` + `message` SSE events in the BFF once the synchronous POST returns.
- Error mapping: Wrap FastAPI `{"detail": ...}` (and `500` text) into `{ code, message_key, field_errors }`.

## 5. Verified Test Run-Order
1. `GET /health` -> confirm `200 {"status": "ok"}`.
2. Text complaint with GPS -> expect `status: "TICKETED"`, `case_action: "NEW_CASE"`.
3. Duplicate text near same GPS -> expect `case_action: "FOLD"`, `unique_reporter_count: 2`.
4. Text without location/ward -> expect `INTERRUPTED_ACTIVE_CLARIFICATION` -> call `/clarify` -> expect `TICKETED`; call `/clarify` again -> expect `409`.
```

### 14B. Backend Facts for Official Portal Planning

```markdown
# JanSahayak Backend Facts for Official Portal Planning

## 1. Auth & Roles Reality
- **Zero officer authentication or RBAC exists.** Every `/api/v1/official/*` endpoint is publicly callable (`operator_id` is an unverified string in JSON bodies).
- Add officer auth (JWT/session + `officer_users` table with `role`, `department`, `ward_or_gp`/`district` scope) before production exposure.

## 2. Available Official Endpoints & Data Today
- **Dashboard (`GET /api/v1/official/dashboard`):** Returns `total_master_cases`, `active_master_cases`, `reopened_l2_cases`, `p0_incidents`, `total_dispatches`, `by_department`, `by_urgency`.
- **Cases & P0s (`GET /api/v1/official/cases?limit=100`, `GET /api/v1/official/cases/{case_id}`):** Returns `master_cases` (with `lat`, `lon`, `ward_or_gp`, `unique_reporter_count`, `priority_score`, `escalation_level`, `assigned_queue`, `sla_hours`, `status`) and `p0_incidents`.
- **Case Status Update (`POST /api/v1/official/cases/{case_id}/status`):** Transitions `status` among `OPEN | IN_PROGRESS | CLOSED | REOPENED_L2` and logs to `audit_ledger`. Closing a case (`CLOSED`) activates 30-day fake-closure detection for future citizen reports.
- **HITL Queue (`GET /api/v1/official/hitl/queue`):** Lists paused `HITL_TRIAGE` (LLM schema failures) and `HITL_OPERATOR` (low confidence `<0.85`, unclear jurisdiction, or unresolved modality conflicts).
  - Resolve via `POST /api/v1/official/hitl/{thread_id}/triage` or `POST /api/v1/official/hitl/{thread_id}/resolve` (`confirm` or `override`). Resumes paused LangGraph thread to dispatch and logs to `triage_corrections`.
- **Audit Feed (`GET /api/v1/official/audit-feed?limit=100`):** Returns `dm_audit_feed` (fake-closure L2 alerts), `triage_corrections`, and `audit_ledger`.

## 3. Ranked Backend Gaps to Build First
1. **[P0] Officer Auth & Scoping:** Login, JWT/cookies, roles (`block_officer`, `district_nodal`, `dm`, `admin`, `operator`), and department/geography query filters.
2. **[P0] Filtered/Paginated Case List & Detail History:** Add `status`, `department`, `ward_or_gp`, `offset`/`cursor` filters to `/official/cases`, and join `audit_ledger` + `case_citizens` on case detail.
3. **[P1] SLA Overdue & Escalation Worker:** `sla_hours` is stored, but no background timer/cron marks breaches or advances L0->L1->L2 automatically. Add an overdue query + scheduler.
4. **[P1] DM Audit Acknowledge/Resolve:** Add `status`/`acknowledged_by` columns and `POST /api/v1/official/audit-feed/{event_id}/ack` so DMs can clear fake-closure alerts.
5. **[P2] Desk Assignment, Closing Proof, Spike Detection, CSV Export & Citizen Notifications:** Add `assigned_officer_id`, proof upload, Z-score spike endpoint, CSV export, and SMS/WhatsApp webhook notifications.

## 4. Database, Seed & Realtime Constraints
- **DB:** Dual-mode (`SQLiteCaseRepository` + `SqliteSaver` currently active; `PostgresCaseRepository` with `pgvector` + `PostGIS` + `PostgresSaver` implemented in `db/init.sql` & `postgres_store.py`, unverified live).
- **Seed Data:** Zero seed data (`0` districts, `0` desks in DB, `0` preloaded tickets). `DEPARTMENT_ONTOLOGY` is hardcoded in `src/jansahayak/rules/ontology.py`.
- **Realtime:** Polling only (`GET /official/hitl/queue`, `GET /official/audit-feed`); no WebSocket/SSE push.
```

---

## 15. Open questions for the human

1. **Auth Ownership:** Should citizen login/OTP/sessions and officer RBAC live in this FastAPI backend or in the Next.js BFF / an external auth service?
2. **PostgreSQL vs SQLite:** When switching `DB_BACKEND=postgres`, do you want us to deploy `docker-compose.yml` + `db/init.sql` and run live verification against `pgvector` + `PostGIS`?
3. **Cartridge & Geo Scope:** Is this deployment single-municipality (fixed `ontology.py`) or multi-tenant/multi-state requiring runtime cartridge JSONs and LGD district/block/ward master tables?
4. **Media Storage & Previews:** Should uploaded photos/audio move to S3/MinIO with signed URLs, or should FastAPI expose an authenticated media-serving endpoint from `UPLOAD_DIR`?
5. **VLM `"null"` & Upload Validation Fixes:** Should we patch the `"null"` string check in `nodes/fusion.py:76` and add strict MIME/size validation (`415`/`413`) on `/api/v1/citizen/grievances/upload`?
6. **SLA Escalation & Citizen Notifications:** Do you want a background scheduler (APScheduler/Celery) to advance L0->L1->L2 on `sla_hours` expiry and send citizen notifications?

---

## Self-Check & Audit Limitations

### Self-Check Checklist
- [x] Every route in `src/jansahayak/api/app.py` (all 14 routes) appears in Section 6.
- [x] Every table in `db/init.sql` and `sqlite_store.py` (8 app tables + LangGraph checkpointer tables) appears in Section 4.
- [x] Every graph node in `src/jansahayak/graph.py` (all 17 nodes) appears in Section 2.
- [x] Every env var in `src/jansahayak/config.py` and `docker-compose.yml` appears in Section 0 (no secret values printed).
- [x] All 12 samples in Section 12 exist on disk under `docs/handoff/samples/` + `docs/handoff/openapi.json` + `docs/handoff/benchmark_latencies.json`.
- [x] Every behavior statement carries a status tag (`IMPLEMENTED` / `PARTIAL` / `NOT IMPLEMENTED`) and `[file:line]` or `[observed: ...]` source.

### Audit Limitations
1. **`DB_BACKEND=postgres` (`PostgresCaseRepository` + `PostgresSaver` + `db/init.sql`):** `UNVERIFIED (static read only)` — Docker Engine was not running on the audit host `[observed: docker ps failed]`.
2. **Alternate AI Providers (`LLM_PROVIDER=ollama`, `AUDIO_PROVIDER=bhashini` / `faster_whisper` / `openai_whisper_api`, `EMBEDDING_PROVIDER=ollama` / `openai_compatible`):** `UNVERIFIED (static read only)` live (verified via unit tests with stubbed HTTP only); live audit ran with `openai_compatible` (`gpt-4o-mini`), `whisper_hf` (`openai/whisper-small`), and `sentence_transformers` (`paraphrase-multilingual-MiniLM-L12-v2`).
3. **`POST /api/v1/official/hitl/{thread_id}/triage` (`HITL_TRIAGE`) & `P0_FAST_PATH` & Video Keyframes (`extract_video_keyframe_b64`):** Verified in `pytest` (with stubbed LLM/VLM) and static code read; not triggered in the live OpenAI curl capture pack because `gpt-4o-mini` returned valid JSON on the first try and test media used JPEG/WAV rather than MP4/live-hazard imagery.
4. **LangSmith Live Span Ingestion:** `LANGSMITH_TRACING` was forced `false` in the scratch audit server so scratch runs wouldn't pollute the user's live LangSmith project; LangSmith config loading was verified separately (`enabled: True`).
