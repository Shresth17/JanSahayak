# janSahayak Citizen Portal

Mobile-first, voice-first, accessible Next.js App Router portal for citizen intake, triage, and tracking, built with a server-side BFF (`/api/*`) and swappable `BackendClient` (`InMemoryBackendClient` for local/demo mode, `HttpBackendClient` for FastAPI).

## Quick Start (Fresh Clone)

Use Node.js 22.13 or later in the 22.x series, or Node.js 24 or later. Check
your version with `node --version` before installing dependencies. If you upgrade
Node.js, open a new terminal and run `pnpm install` again.

```bash
pnpm i
pnpm dev
```

Open `http://localhost:3000`. With default environment flags (`BACKEND_MODE=mock`, `AUTH_MODE=demo_last4`), the app runs fully in-process with zero external services, real `HttpOnly` session cookies, simulated SSE streaming, and synthesized audio clips.

To enable the right-side Pipeline Inspector during local testing, copy `.env.example` to `.env.local` and set:

```env
NEXT_PUBLIC_ENABLE_INSPECTOR=true
```

## Environment Flags (`.env.example`)

| Variable | Default | Description |
| --- | --- | --- |
| `BACKEND_MODE` | `mock` | Server-only. `mock` uses `InMemoryBackendClient`; `agent` connects live FastAPI Civic Grievance Agent (`/api/v1/citizen/grievances*`, `/api/v1/official/cases*`) with local demo session/profile storage; `http` proxies all routes to `API_BASE_URL`. |
| `API_BASE_URL` | `""` | FastAPI base URL when `BACKEND_MODE=http` or `BACKEND_MODE=agent`. |
| `AUTH_MODE` | `demo_last4` | Server-only. Mirrored into `PortalConfig.auth.method` (`demo_last4` \| `otp`). |
| `NEXT_PUBLIC_ENABLE_INSPECTOR` | `false` | Build-time flag. Dead-code-eliminates the Inspector bundle when `false`. |
| `ALLOW_DEMO_IN_PROD` | `false` | Must be `true` to allow `BACKEND_MODE=mock` or `AUTH_MODE=demo_last4` when `NODE_ENV=production`; otherwise `/api/*` returns `503 DEMO_MODE_BLOCKED`. |

## Demo Login Rule

- Enter any valid 10-digit Indian mobile number starting with `6–9` (e.g. `9876543210`).
- Enter the **last 4 digits** of that number (e.g. `3210`) as the access code and accept the DPDP consent checkbox.
- Submitting a mismatched 4-digit code (e.g. `9999`) reaches the server's `401 AUTH_INVALID_CREDENTIALS` state; 5 consecutive failures trigger `429 AUTH_RATE_LIMITED` with a live `Retry-After` countdown.
- First login inserts a user record (`is_new_user=true`) and routes to optional `/onboarding`; repeat logins update `last_login_at` without duplicating records (`is_new_user=false`).

## Available Scripts

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Next.js development server (`http://localhost:3000`) |
| `pnpm build` | Build production bundle (`next build`) |
| `pnpm start` | Run production build (`next start`) |
| `pnpm typecheck` | Strict TypeScript check (`tsc --noEmit`, `noUncheckedIndexedAccess`, zero `any`) |
| `pnpm lint` | ESLint with strict `jsx-a11y`, React Hooks, and layer boundary enforcement |
| `pnpm test` | Run Vitest unit, RTL component, BFF route, and `BackendClient` contract tests |
| `pnpm format` | Format source and documentation with Prettier |

## Production Bundle Footprint

Measured from `next build` (`NEXT_PUBLIC_ENABLE_INSPECTOR=false`):
- Total client static assets (`.next/static/chunks`, 28 JS/CSS chunks uncompressed): **1201 KB**
- Largest individual client chunk: **224.2 KB**
- Inspector bundle presence when `NEXT_PUBLIC_ENABLE_INSPECTOR=false`: **0 chunks** (dead-code-eliminated)
- Heavy client modules (`exifr`, audio recorder, Inspector) are dynamically imported on demand.

## Key Security & Architecture Highlights

- **Session & Cookies**: BFF sets `HttpOnly`, `SameSite=Lax`, `Path=/` (`Secure` outside localhost) cookies `js_at` (~15m) and rotating `js_rt` (~30d). Middleware performs a coarse cookie-presence gate only; real token verification and single-flight refresh run inside `bffFetch()` in route handlers.
- **PII Protection**: Drafts and outbox stay strictly in memory (`MemoryOutboxStore`). The full phone number never appears in URLs, tokens, client storage, analytics, or logs, and `/api/me` returns `phone_masked` only.
- **Cartridge-Agnostic UI**: Location hierarchies (`location.levels[]`), extra profile fields (`profileFields[]`), quick actions, upload limits, and ETA units (`hours` \| `days` via `formatEta`) are driven by `PortalConfig` (`GET /api/portal-config`).

See [ARCHITECTURE.md](./ARCHITECTURE.md) for P1/P2 scope boundaries, dependency rules, and step-by-step extension recipes, and [src/core/api/contract.md](./src/core/api/contract.md) for API/SSE data contracts.
