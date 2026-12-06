# janSahayak Citizen Portal — Architecture

## 1. Scope Tiers (P1 vs P2)
- **P1 (Built Now)**:
  - Next.js App Router BFF (`/api/*`) + swappable `BackendClient` (`InMemoryBackendClient` / `HttpBackendClient`).
  - Registry-driven Authentication (`PhoneLastFourProvider` active, `PhoneOtpProvider` disabled stub), HttpOnly cookies (`js_at`, `js_rt`), single-flight refresh, coarse middleware gate.
  - Voice-first, multimodal Chat Home (text + images with EXIF GPS & location fallback + audio recorder + multi-part send + clarifier interrupt resume + SSE + polling fallback + in-memory outbox).
  - Registry-driven Message Renderers, Attachment Plugins, Audio Playback store, Listen control (recorded audioUrl + optional browser TTS fallback).
  - Config-driven (`PortalConfig`) onboarding, profile sections, and complaint list/detail with escalation ladder.
  - Lazy-loaded Inspector (`NEXT_PUBLIC_ENABLE_INSPECTOR=true`) for scenario simulation, live pipeline trace, and mock DB viewer.
- **P2 (Deferred — Named Seams Only, Zero P1 Edits Needed Later)**:
  - **Nonce-based strict CSP**: `next.config.ts` ships baseline security headers + `Content-Security-Policy-Report-Only`. Strict nonce CSP plugs into `middleware.ts` later without changing components.
  - **Service worker + offline outbox (IndexedDB)**: `OutboxStore` interface in `src/core/chat/outbox.ts` defaults to `MemoryOutboxStore`; P2 swaps in `IndexedDbOutboxStore` + SW registration without touching chat UI.
  - **Web Worker image processing**: `ImageProcessor` interface in `src/core/media/image.ts` uses `MainThreadImageProcessor`; P2 swaps in a Worker-backed implementation.
  - **Live waveform + hold/lock recording gestures**: `AudioRecorder` uses a modular recorder hook/strategy seam; P2 adds AnalyserNode waveform and pointer hold/lock gestures.
  - **UI locales `awa`, `bho`, `ur` (RTL + Nastaliq)**: `LocaleRegistry` in `src/shared/i18n/registry.ts` + logical CSS properties (`ms-`, `pe-`, `text-start`) + `<html dir>` ready for one-line registration.
  - **Playwright E2E, axe CI, Husky, bundle-budget enforcement**: CI/tooling additions layered on top of P1 scripts.
  - **`/dev/gallery`**: Standalone component showcase route can be added under `src/app/dev/gallery/` without modifying P1 modules.
  - **WebSocket transport**: `ChatTransport` interface in `src/core/chat/transport.ts` defaults to `RestSseTransport`; P2 registers `WebSocketTransport`.
  - **Real OTP**: `AuthProviderRegistry` in `src/core/auth/registry.ts` already ships the disabled `PhoneOtpProvider` stub.
  - **Resumable chunked upload**: `UploadStrategy` interface in `src/core/media/upload.ts` defaults to `MultipartXhrUploadStrategy`.

## 2. Layering & Enforced Boundaries
Enforced via ESLint `no-restricted-imports` in `eslint.config.mjs`:
1. `src/core/` — Strictly framework-agnostic TypeScript (no React, no `next/*`, no `server/`).
2. `src/shared/` — Reusable UI primitives, hooks, i18n registry, and providers (imports only `core/`).
3. `src/features/` — Vertical React modules (`auth`, `chat`, `profile`, `tickets`, `inspector`). Cross-feature imports go ONLY through `src/features/<name>/index.ts`.
4. `src/app/` — Thin App Router routes & BFF route handlers (`/api/*`). UI routes never import `src/server/`.
5. `src/server/` — `InMemoryBackendClient`, `HttpBackendClient`, `bffFetch` wiring, mock DB (`globalThis.__janSahayakMock`). Imported only by `/api/*`, `instrumentation.ts`, and tests.

## 3. Recorded Architectural Assumptions
- **Local Fonts (`next/font/local`)**: Bundled `Inter` variable and `Noto Sans Devanagari` (400–700) `.woff2` files via `@fontsource*` into `src/app/fonts/` so `next build` works hermetically without runtime or build-time dependency on external Google Fonts servers.
- **Cartridge-Agnosticism**: Components never embed domain terms (`district`, `block`, `Jansunwai`, department names, or hardcoded `days` units). All domain labels, location hierarchies, profile fields, quick actions, and limits come from `PortalConfig`, backend responses, and `formatEta()`.
- **Mock Persistence**: `globalThis.__janSahayakMock` preserves users, tokens, conversations, messages, tickets, and interrupts across Next.js HMR reloads during `next dev`.
- **PII Minimization**: Drafts remain strictly in memory (never `localStorage`), phone numbers never enter URLs/tokens/logs/analytics, and telemetry adapters pass through `scrubPii()`.

## 4. Extension Recipes ("How to Add X in 5 Steps")

### A. Switching Auth Provider (e.g., `PhoneLastFourProvider` -> `PhoneOtpProvider`, zero login page edits)
1. Create a new provider module in `src/core/auth/providers/myProvider.ts` implementing `AuthProvider` (`steps[]`, format-only Zod `schema`, `submit()`).
2. Add localized labels/errors under `auth.providers.<id>.*` in `src/shared/i18n/hi.json` and `en.json`.
3. Register the provider in `src/core/auth/providers/index.ts` via `registerAuthProvider(MyProvider, { enabled: true })` (see the shipped disabled stub `PhoneOtpProvider` in `src/core/auth/providers/phoneOtp.ts`).
4. Ensure `PortalConfig.auth.method` returns the matching method (`"phone_otp"` via `AUTH_MODE=otp` on the BFF).
5. `AuthForm` in `src/features/auth/AuthForm.tsx` automatically renders all steps (`request` -> `verify`) and fields without editing `src/app/(public)/login/page.tsx`.

### B. Adding a Message Part Renderer (5 Steps)
1. Create a React renderer in `src/features/chat/renderers/MyPartRenderer.tsx` implementing `MessageRendererProps<MyPart>`.
2. Add the part schema to `KnownMessagePartSchema` in `src/core/api/schemas.ts` (unknown kinds automatically hit the fallback renderer).
3. Register it in `src/features/chat/renderers/index.ts` inside `ensureDefaultMessageRenderersRegistered()` via `registerMessageRenderer("my_kind", MyPartRenderer)` (or `registerCustomMessageRenderer`).
4. Add any UI chrome strings to `src/shared/i18n/hi.json` and `en.json`.
5. Add a unit/RTL test covering rendering and accessibility.

### C. Swapping Chat Transport (e.g., WebSocket in P2, 5 Steps)
1. Implement `ChatTransport` (`history`, `send`, `subscribe`) in `src/core/chat/transport.ts` or `src/core/chat/wsTransport.ts`.
2. Reuse `SseEventSchema` / `MessagePartSchema` from `src/core/api/schemas.ts` to validate incoming frames at the boundary.
3. Export a `webSocketChatTransport` instance.
4. Inject or select it when constructing `useConversationStream(id, transport)` / `ChatShell`.
5. No message list or composer components require edits.

### D. Adding an Attachment Plugin — Worked Example: PDF Document (5 Steps)
1. Create `src/features/chat/attachments/pdfPlugin.tsx` implementing `AttachmentPlugin<{ pageCount?: number }>`:
   - `id: "pdf"`, `labelKey: "chat.attachPdf"`, `icon: FileText`, `accept: ["application/pdf"]`, `maxBytes: 10 * 1024 * 1024`, `maxCount: 2`.
   - `isEnabled(cfg)`: check `(cfg.uploadLimits as Record<string, unknown>).allowPdf !== false`.
   - `acquire(ctx)`: open file picker, check PDF magic bytes (`%PDF-`), return `StagedAttachment[]`.
   - `Preview`: render a compact PDF chip with filename + remove button (revoking preview URL).
   - `appendTo(fd, a)`: `fd.append("documents", a.file)`.
2. Add `"chat.attachPdf"` key to `src/shared/i18n/hi.json` and `en.json`.
3. Register in `src/features/chat/attachments/imagePlugin.tsx` (or `attachments/index.ts`): `registerAttachmentPlugin(pdfAttachmentPlugin)`.
4. Extend `ChatShell` `sendCompositePayload` only if a new `meta` field is required; `AttachmentMenu` and preview rendering automatically iterate `getEnabledAttachmentPlugins(config)`.
5. Add unit test checking PDF magic-byte validation and `appendTo`.

### E. Adding a Profile Section (5 Steps)
1. Create a section component in `src/features/profile/sections/MySection.tsx` implementing `ProfileSectionProps`.
2. Add the section title key under `profile.sections.<id>` in `src/shared/i18n/hi.json` and `en.json`.
3. Register it in `src/features/profile/sections/index.ts` via `registerProfileSection({ id, titleKey, icon, order, Component, guard })`.
4. Use `react-hook-form` + `createZodResolver` + `onUpdateMe` for optimistic `PATCH /api/me` updates with rollback.
5. Add unit/RTL tests covering form validation and guard visibility.

### F. Adding a UI Locale (e.g., `awa`, `bho`, or `ur` RTL + Nastaliq in P2, 5 Steps)
1. Create `src/shared/i18n/ur.json` with translated UI chrome keys (missing keys fall back via `fallback[]`).
2. Register it in `src/shared/i18n/registry.ts` via `registerLocale({ code: "ur", label: "Urdu", nativeLabel: "اردو", dir: "rtl", fallback: ["hi", "en"], catalog: urCatalog })`.
3. Optionally load a Nastaliq font via `next/font/local` and bind it to `[dir="rtl"]` in `src/app/globals.css`.
4. Add `"ur"` to `PortalConfig.supportedLanguages[]` on the backend/sample configs.
5. All layout spacing already uses logical CSS properties (`ms-`, `pe-`, `text-start`), so RTL flips automatically.

## 5. Security, Privacy & Production Guard Summary
- **Production Guard (`src/instrumentation.ts` & `src/server/backend.ts`)**: When `NODE_ENV=production` and (`BACKEND_MODE=mock` or `AUTH_MODE=demo_last4`) without `ALLOW_DEMO_IN_PROD=true`, startup logs an error and every `/api/*` endpoint returns HTTP `503 DEMO_MODE_BLOCKED`. When explicitly allowed (`ALLOW_DEMO_IN_PROD=true`), startup logs a warning and forces `PortalConfig.auth.demoBanner=true`.
- **CSRF & Headers**: Mutating BFF handlers verify `Origin` / `Host` (`403 CSRF_ORIGIN_MISMATCH`). Baseline security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`, and `Content-Security-Policy-Report-Only`) are attached in `next.config.ts`.
- **Single-Flight Token Refresh**: `src/core/session/bffFetch.ts` deduplicates concurrent refresh attempts keyed by refresh token so parallel queries with an expired `js_at` never collide on rotating `js_rt` tokens.
- **PII Scrubber & Nudge**: `src/core/privacy/scrubber.ts` strips phone, Aadhaar, access-code, and message-body fields from telemetry/error reporting and displays a non-blocking draft nudge when phone/12-digit ID patterns are typed.

## 6. Verification & Contract Suite
- `src/tests/backendClient.contract.test.ts` runs scenarios 0–8 against `InMemoryBackendClient` and can be re-targeted at a staging `HttpBackendClient`.
- `src/tests/bffRoutes.test.ts` verifies `HttpOnly` cookie attributes, transparent single-flight refresh on `/api/me`, CSRF protection, and `503 DEMO_MODE_BLOCKED`.
