import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/core/api/errors";
import { bffFetch, SessionExpiredError, singleFlightRefresh } from "./bffFetch";
import { isMiddlewareSessionAllowed } from "./cookies";

describe("isMiddlewareSessionAllowed", () => {
  it("allows route if either js_at or js_rt is present", () => {
    expect(isMiddlewareSessionAllowed(true, false)).toBe(true);
    expect(isMiddlewareSessionAllowed(false, true)).toBe(true);
    expect(isMiddlewareSessionAllowed(true, true)).toBe(true);
    expect(isMiddlewareSessionAllowed(false, false)).toBe(false);
  });
});

describe("bffFetch single-flight refresh", () => {
  it("shares a completed rotation briefly without extending the window on each request", async () => {
    vi.useFakeTimers();
    try {
      const pair = { access_token: "access-1", refresh_token: "refresh-1", expires_in_s: 900 };
      const refresh = vi.fn().mockResolvedValueOnce(pair).mockRejectedValue(new SessionExpiredError());
      expect(await singleFlightRefresh("old-cookie", refresh)).toBe(pair);
      vi.advanceTimersByTime(2000);
      expect(await singleFlightRefresh("old-cookie", refresh)).toBe(pair);
      expect(refresh).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1001);
      await expect(singleFlightRefresh("old-cookie", refresh)).rejects.toBeInstanceOf(SessionExpiredError);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("deduplicates concurrent refreshes for the same refresh token", async () => {
    let refreshCalls = 0;
    const refreshFn = vi.fn(async (rt: string) => {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return {
        access_token: `new_at_from_${rt}`,
        refresh_token: "new_rt",
        expires_in_s: 900,
      };
    });

    const runWithToken = vi.fn(async (at: string) => {
      if (at === "expired_at") {
        throw new AppError({
          status: 401,
          code: "AUTH_SESSION_EXPIRED",
          messageKey: "errors.authSessionExpired",
        });
      }
      return `ok:${at}`;
    });

    const results = await Promise.all([
      bffFetch({ accessToken: "expired_at", refreshToken: "rt_shared", refreshFn, runWithToken }),
      bffFetch({ accessToken: "expired_at", refreshToken: "rt_shared", refreshFn, runWithToken }),
      bffFetch({ accessToken: undefined, refreshToken: "rt_shared", refreshFn, runWithToken }),
    ]);

    expect(refreshCalls).toBe(1);
    expect(results.every((r) => r.data === "ok:new_at_from_rt_shared")).toBe(true);
    expect(results.every((r) => r.rotatedTokens?.refresh_token === "new_rt")).toBe(true);
  });

  it("throws SessionExpiredError when refresh fails", async () => {
    await expect(
      bffFetch({
        accessToken: undefined,
        refreshToken: "bad_rt",
        refreshFn: async () => {
          throw new Error("invalid");
        },
        runWithToken: async () => "never",
      }),
    ).rejects.toBeInstanceOf(SessionExpiredError);
  });
});
