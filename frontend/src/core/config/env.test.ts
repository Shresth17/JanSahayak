import { describe, expect, it } from "vitest";
import { evaluateDemoGuard } from "./env";

describe("evaluateDemoGuard", () => {
  it("blocks mock or demo_last4 in production unless ALLOW_DEMO_IN_PROD=true", () => {
    const blockedMock = evaluateDemoGuard({
      NODE_ENV: "production",
      BACKEND_MODE: "mock",
      AUTH_MODE: "otp",
      ALLOW_DEMO_IN_PROD: "false",
    });
    expect(blockedMock.isBlockedInProd).toBe(true);

    const blockedDemoAuth = evaluateDemoGuard({
      NODE_ENV: "production",
      BACKEND_MODE: "http",
      AUTH_MODE: "demo_last4",
      ALLOW_DEMO_IN_PROD: "false",
    });
    expect(blockedDemoAuth.isBlockedInProd).toBe(true);
  });

  it("allows demo in production with warning & forced demo banner when ALLOW_DEMO_IN_PROD=true", () => {
    const allowed = evaluateDemoGuard({
      NODE_ENV: "production",
      BACKEND_MODE: "mock",
      AUTH_MODE: "demo_last4",
      ALLOW_DEMO_IN_PROD: "true",
    });
    expect(allowed.isBlockedInProd).toBe(false);
    expect(allowed.shouldWarnDemoInProd).toBe(true);
    expect(allowed.forceDemoBanner).toBe(true);
  });

  it("allows clean production configuration when BACKEND_MODE=http or agent and AUTH_MODE=otp", () => {
    const clean = evaluateDemoGuard({
      NODE_ENV: "production",
      BACKEND_MODE: "http",
      AUTH_MODE: "otp",
      API_BASE_URL: "https://api.example.gov.in",
    });
    expect(clean.isBlockedInProd).toBe(false);
    expect(clean.isDemoMode).toBe(false);
    expect(clean.forceDemoBanner).toBe(false);

    const cleanAgent = evaluateDemoGuard({
      NODE_ENV: "production",
      BACKEND_MODE: "agent",
      AUTH_MODE: "otp",
      API_BASE_URL: "https://sit-excluding-respect-cayman.trycloudflare.com",
    });
    expect(cleanAgent.backendMode).toBe("agent");
    expect(cleanAgent.isBlockedInProd).toBe(false);
  });
});
