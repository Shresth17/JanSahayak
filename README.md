# JanSahayak

Unified repository containing the **Citizen Portal** (`frontend/`) and the **Civic Grievance Agent API** (`backend/`).

## Repository Structure

- [`frontend/`](./frontend): Mobile-first, voice-first Next.js App Router Citizen Portal with BFF route handlers (`/api/*`), camera & voice capture, bilingual (`en` / `hi`) screen & TTS controls, and live agent integration (`BACKEND_MODE=agent`). See [frontend/README.md](./frontend/README.md) and [frontend/ARCHITECTURE.md](./frontend/ARCHITECTURE.md).
- [`backend/`](./backend): FastAPI + LangGraph civic grievance triage, geo-semantic radar, 1-turn active clarification, and dispatch engine (merged from `Prateek-byte/jansahayak-backend` with history preserved). See [backend/README.md](./backend/README.md).

## Running Locally

### 1. Backend (`backend/`)

```bash
cd backend
python run.py
# or: python -m uvicorn jansahayak.api.app:get_app --factory --app-dir src --reload --port 8000
```

See [backend/README.md](./backend/README.md) for `.env`, PostgreSQL/SQLite, Ollama, Whisper, and LangSmith configuration.

### 2. Frontend (`frontend/`)

Use Node.js 22.13 or newer in the 22.x series, or Node.js 24 or newer. Check
with `node --version`; after upgrading Node.js, open a new terminal before
installing dependencies.

```bash
cd frontend
pnpm i
cp .env.example .env.local
```

Configure `frontend/.env.local`:

```env
BACKEND_MODE=agent
API_BASE_URL=http://localhost:8000
AUTH_MODE=demo_last4
NEXT_PUBLIC_ENABLE_INSPECTOR=false
ALLOW_DEMO_IN_PROD=false
```

Then start the portal:

```bash
pnpm dev
```

Open `http://localhost:3000`.
