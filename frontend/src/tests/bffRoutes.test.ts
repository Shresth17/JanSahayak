import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as loginHandler } from "@/app/api/auth/login/route";
import { GET as healthHandler } from "@/app/api/health/route";
import { GET as getMeHandler, PATCH as patchMeHandler } from "@/app/api/me/route";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@/core/session/cookies";
import { getMockStore, resetMockStore } from "@/server/mock/db";

describe("BFF route handlers, HttpOnly cookies, CSRF, and production guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetMockStore();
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
    const meRes = await getMeHandler(meReq);
    expect(meRes.status).toBe(200);
    const rotatedAt = meRes.cookies.get(ACCESS_COOKIE_NAME);
    const rotatedRt = meRes.cookies.get(REFRESH_COOKIE_NAME);
    expect(rotatedAt?.value).toBeTruthy();
    expect(rotatedAt?.value).not.toBe(atCookie!.value);
    expect(rotatedRt?.value).not.toBe(rtCookie!.value);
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
