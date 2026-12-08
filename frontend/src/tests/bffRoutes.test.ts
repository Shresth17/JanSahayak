import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as loginHandler } from "@/app/api/auth/login/route";
import { POST as logoutHandler } from "@/app/api/auth/logout/route";
import { GET as historyHandler } from "@/app/api/conversations/[id]/messages/route";
import { GET as healthHandler } from "@/app/api/health/route";
import { GET as getMeHandler, PATCH as patchMeHandler } from "@/app/api/me/route";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@/core/session/cookies";
import { getMockStore, resetMockStore } from "@/server/mock/db";
import { createOfficialToken } from "@/server/officialAuth";
import { OFFICIAL_COOKIE_NAME } from "@/core/session/cookies";
import { GET as reportsHandler } from "@/app/api/official/cases/[caseId]/reports/route";

describe("BFF route handlers, HttpOnly cookies, CSRF, and production guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetMockStore();
  });

  it("restricts case report summaries to signed-in officials in the case department", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BACKEND_MODE", "mock");
    getMockStore().tickets.set("JS-123", {
      ownerUserId: "citizen-1",
      detail: { trackingId: "JS-123", status: "routed", createdAt: "2026-01-01T00:00:00Z", primaryDepartment: { id: "water", label: "Water" }, secondaryDepartments: [], summary: "Water leak near school", timeline: [] },
    });
    const context = { params: Promise.resolve({ caseId: "JS-123" }) };
    const req = (cookie?: string) => new NextRequest("http://localhost:3000/api/official/cases/JS-123/reports", { headers: cookie ? { cookie } : {} });
    expect((await reportsHandler(req(), context)).status).toBe(401);
    const wrongDesk = createOfficialToken({ operatorId: "off-1", department: "Electricity" });
    expect((await reportsHandler(req(`${OFFICIAL_COOKIE_NAME}=${wrongDesk.token}`), context)).status).toBe(403);
    const rightDesk = createOfficialToken({ operatorId: "off-2", department: "Water" });
    const response = await reportsHandler(req(`${OFFICIAL_COOKIE_NAME}=${rightDesk.token}`), context);
    expect(response.status).toBe(200);
    expect((await response.json()).reports[0].summary).toBe("Water leak near school");
  });

  it("blocks /api/* with 503 DEMO_MODE_BLOCKED in production unless ALLOW_DEMO_IN_PROD=true", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BACKEND_MODE", "mock");
    vi.stubEnv("AUTH_MODE", "demo_last4");
    vi.stubEnv("ALLOW_DEMO_IN_PROD", "false");

    const res = await healthHandler();
    expect(res.status).toBe(503);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("DEMO_MODE_BLOCKED");
  });

  it("sets HttpOnly session cookies on login and refreshes transparently when js_at expires", async () => {
    const loginReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        origin: "http://localhost:3000",
        host: "localhost:3000",
      },
      body: JSON.stringify({
        phone_e164: "+919876543210",
        access_code: "3210",
        consent_version: "dpdp-v1",
      }),
    });

    const loginRes = await loginHandler(loginReq);
    expect(loginRes.status).toBe(200);
    const atCookie = loginRes.cookies.get(ACCESS_COOKIE_NAME);
    const rtCookie = loginRes.cookies.get(REFRESH_COOKIE_NAME);
    expect(atCookie?.httpOnly).toBe(true);
    expect(atCookie?.path).toBe("/");
    expect(atCookie?.sameSite).toBe("lax");
    expect(rtCookie?.httpOnly).toBe(true);

    // Expire access token in mock DB while keeping refresh token valid
    const store = getMockStore();
    const record = store.accessTokens.get(atCookie!.value);
    expect(record).toBeDefined();
    record!.expiresAt = Date.now() - 1000;

    const meReq = new NextRequest("http://localhost:3000/api/me", {
      method: "GET",
      headers: {
        host: "localhost:3000",
        cookie: `${ACCESS_COOKIE_NAME}=${atCookie!.value}; ${REFRESH_COOKIE_NAME}=${rtCookie!.value}`,
      },
    });
    const missing = await historyHandler(meReq, { params: Promise.resolve({ id: "removed-thread" }) });
    expect(missing.status).toBe(404);
    expect(missing.cookies.get(REFRESH_COOKIE_NAME)?.value).toBeTruthy();
    // A second request was sent with the same cookies before the 404 arrived.
    const meRes = await getMeHandler(meReq);
    expect(meRes.status).toBe(200);
    const rotatedAt = meRes.cookies.get(ACCESS_COOKIE_NAME);
    const rotatedRt = meRes.cookies.get(REFRESH_COOKIE_NAME);
    expect(rotatedAt?.value).toBeTruthy();
    expect(rotatedAt?.value).not.toBe(atCookie!.value);
    expect(rotatedRt?.value).not.toBe(rtCookie!.value);
    expect(rotatedRt?.value).toBe(missing.cookies.get(REFRESH_COOKIE_NAME)?.value);

    await logoutHandler(new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: meReq.headers,
    }));
    expect((await getMeHandler(meReq)).status).toBe(401);
    const afterLogout = new NextRequest("http://localhost:3000/api/me", {
      headers: { cookie: `${ACCESS_COOKIE_NAME}=${rotatedAt!.value}; ${REFRESH_COOKIE_NAME}=${rotatedRt!.value}` },
    });
    expect((await getMeHandler(afterLogout)).status).toBe(401);
  });

  it("rejects cross-origin mutations with 403 CSRF_ORIGIN_MISMATCH", async () => {
    const crossOriginPatch = new NextRequest("http://localhost:3000/api/me", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        host: "localhost:3000",
        origin: "https://attacker.example",
      },
      body: JSON.stringify({ display_name: "Evil" }),
    });
    const res = await patchMeHandler(crossOriginPatch);
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("CSRF_ORIGIN_MISMATCH");
  });
});
