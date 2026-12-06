import type { AuthTokenPair } from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";

declare global {
  var __janSahayakInFlightRefreshes: Map<string, Promise<AuthTokenPair>> | undefined;
}

function getRefreshFlightMap(): Map<string, Promise<AuthTokenPair>> {
  if (!globalThis.__janSahayakInFlightRefreshes) {
    globalThis.__janSahayakInFlightRefreshes = new Map();
  }
  return globalThis.__janSahayakInFlightRefreshes;
}

/**
 * Ensures concurrent expired requests carrying the same rotating refresh token
 * share one refresh call instead of triggering rotation races.
 */
export async function singleFlightRefresh(
  refreshToken: string,
  refreshFn: (rt: string) => Promise<AuthTokenPair>,
): Promise<AuthTokenPair> {
  const flights = getRefreshFlightMap();
  const existing = flights.get(refreshToken);
  if (existing) {
    return existing;
  }

  const promise = refreshFn(refreshToken).finally(() => {
    flights.delete(refreshToken);
  });
  flights.set(refreshToken, promise);
  return promise;
}

export interface BffFetchParams<T> {
  accessToken?: string;
  refreshToken?: string;
  refreshFn: (rt: string) => Promise<AuthTokenPair>;
  runWithToken: (at: string) => Promise<T>;
}

export interface BffFetchOutcome<T> {
  data: T;
  rotatedTokens: AuthTokenPair | null;
}

export class SessionExpiredError extends AppError {
  constructor() {
    super({
      status: 401,
      code: "AUTH_SESSION_EXPIRED",
      messageKey: "errors.authSessionExpired",
    });
  }
}

export async function bffFetch<T>(params: BffFetchParams<T>): Promise<BffFetchOutcome<T>> {
  const { accessToken, refreshToken, refreshFn, runWithToken } = params;

  if (accessToken) {
    try {
      const data = await runWithToken(accessToken);
      return { data, rotatedTokens: null };
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 401 || !refreshToken) {
        if (err instanceof AppError && err.status === 401 && !refreshToken) {
          throw new SessionExpiredError();
        }
        throw err;
      }
    }
  }

  if (!refreshToken) {
    throw new SessionExpiredError();
  }

  let rotatedTokens: AuthTokenPair;
  try {
    rotatedTokens = await singleFlightRefresh(refreshToken, refreshFn);
  } catch {
    throw new SessionExpiredError();
  }

  try {
    const data = await runWithToken(rotatedTokens.access_token);
    return { data, rotatedTokens };
  } catch (err) {
    if (err instanceof AppError && err.status === 401) {
      throw new SessionExpiredError();
    }
    throw err;
  }
}
