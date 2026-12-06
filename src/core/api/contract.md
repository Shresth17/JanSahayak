# janSahayak Citizen Portal — API & BFF Data Contracts

Every endpoint exposed by the Next.js BFF (`/api/*`) mirrors the upstream FastAPI service via `BackendClient` (`HttpBackendClient` or `InMemoryBackendClient`). All payloads are validated with Zod (`src/core/api/schemas.ts`).

## Error Envelope
All error responses (`4xx`, `5xx`) share a single normalized JSON shape:
```json
{
  "code": "AUTH_INVALID_CREDENTIALS",
  "message_key": "auth.errors.invalidCredentials",
  "retry_after_s": 120,
  "field_errors": { "field": "message_key" }
}
```
Standard status mappings:
- `401 AUTH_INVALID_CREDENTIALS` | `AUTH_SESSION_EXPIRED`
- `403 CSRF_ORIGIN_MISMATCH` | `FORBIDDEN`
- `409 INTERRUPT_ALREADY_RESOLVED` | `CONFLICT`
- `413 PAYLOAD_TOO_LARGE`
- `415 UNSUPPORTED_MEDIA_TYPE`
- `422 VALIDATION_ERROR`
- `429 AUTH_RATE_LIMITED` | `RATE_LIMITED` (includes `Retry-After` header)
- `503 DEMO_MODE_BLOCKED` | `SERVER_ERROR`

## Session Cookies
- `js_at`: Access token (HttpOnly, SameSite=Lax, Path=/, Secure except localhost, ~15m).
- `js_rt`: Rotating refresh token (HttpOnly, SameSite=Lax, Path=/, Secure except localhost, ~30d).
- Mutating BFF routes verify same-origin `Origin` / `Referer`.

## Auth Endpoints
- `POST /api/auth/login`
  - Body: `{ phone_e164: string, access_code: string, consent_version: string }`
  - Response `200`: `{ user_id: string, is_new_user: boolean }` + sets `js_at` and `js_rt` cookies.
  - Errors: `401 AUTH_INVALID_CREDENTIALS`, `429 AUTH_RATE_LIMITED` (+`Retry-After`), `422 VALIDATION_ERROR`, `503 DEMO_MODE_BLOCKED`.
- `POST /api/auth/refresh`
  - Uses `js_rt` with single-flight rotation. Response `200`: `{ ok: true }` + rotated cookies, or `401 AUTH_SESSION_EXPIRED`.
- `POST /api/auth/logout` (`?all=true` optional)
  - Clears cookies and revokes session(s). Response `200`: `{ ok: true }`.

## Portal Config & Geo
- `GET /api/portal-config` -> `PortalConfig` (cartridge metadata, localized welcome/quickActions, upload limits, `auth`, `features`, `location.levels[]`, `profileFields[]`).
- `GET /api/geo/{levelId}?parent_id=` -> `Array<{ id: string, label: string }>`.

## Citizen Profile
- `GET /api/me` -> `{ user_id, phone_masked, display_name?, preferred_locale, preferred_voice_locale?, default_location, profile_extra, consent_version?, consent_at?, notification_prefs? }`. Never returns full `phone_e164`. (`preferred_voice_locale` defaults to `"hi"` and controls audio playback language independently from UI text `preferred_locale`.)
- `PATCH /api/me` -> `MePatch` -> updated `MeResponse`.
- `GET /api/me/export` -> JSON data export for DPDP compliance (phone remains masked or user-authorized summary).
- `DELETE /api/me` -> Deletes citizen profile and clears session cookies.

## Conversations & Messages
- `GET /api/conversations?cursor=` -> `{ items: ConversationSummary[], next_cursor? }`
- `POST /api/conversations` -> `{ conversation: ConversationSummary }`
- `GET /api/conversations/{id}/messages?cursor=` -> `{ items: ChatMessage[], next_cursor? }`
- `POST /api/conversations/{id}/messages` (`multipart/form-data`, header `Idempotency-Key: <client_msg_id>`)
  - Fields: `text?`, `audio?`, `images[]`, `meta` JSON:
    `{ client_msg_id, channel: "web_portal", locale, voice_locale?, app_version, exif_gps?, device_geo?, reply_to_message_id?, interrupt_id?, clarifier_slot? }`
  - Response `201`: `{ user_message: ChatMessage, run_id?: string }`
  - Errors: `409 INTERRUPT_ALREADY_RESOLVED`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`.
- `GET /api/conversations/{id}/events` (`text/event-stream`, supports `Last-Event-ID`)
  - Events: `message`, `pipeline_step`, `status_update`, `error`, and (Inspector only) `trace`.

## Tickets / Complaints
- `GET /api/tickets?status=&cursor=` -> `{ items: TicketSummary[], next_cursor? }`
- `GET /api/tickets/{trackingId}` -> `TicketDetail` (includes `primaryDepartment`, `secondaryDepartments[]`, `eta?`, `escalation?`, `timeline[]`, `corroboratingCitizens?`, `reopened?`).

## Mock Inspector Endpoints (Mock + `NEXT_PUBLIC_ENABLE_INSPECTOR=true` only)
- `GET /api/mock/inspector?reveal=0|1` -> `InspectorSnapshot`
- `POST /api/mock/cartridge` `{ cartridgeId }` -> switches active mock cartridge and returns `PortalConfig`.
