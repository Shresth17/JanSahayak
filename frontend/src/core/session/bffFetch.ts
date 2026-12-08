import type { AuthTokenPair } from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";

interface RefreshFlight {
  promise: Promise<AuthTokenPair>;
  expiresAt: number;
  successor?: string;
}

declare global {
  var __janSahayakRefreshFlights: Map<string, RefreshFlight> | undefined;
}

function getRefreshFlightMap() {
  return (globalThis.__janSahayakRefreshFlights ??= new Map<string, RefreshFlight>());
}

// Parallel requests may reach another route handler before the browser
// receives Set-Cookie from the request that completed the rotation.
const COOKIE_DELIVERY_WINDOW_MS = 3_000;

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
  if (existing && Date.now() < existing.expiresAt) {
    return existing.promise;
  }

  const flight: RefreshFlight = {
    promise: refreshFn(refreshToken),
    expiresAt: Infinity,
  };
  flights.set(refreshToken, flight);
  const remove = () => {
    if (flights.get(refreshToken) === flight) flights.delete(refreshToken);
  };
  try {
    const tokens = await flight.promise;
    flight.successor = tokens.refresh_token;
    flight.expiresAt = Date.now() + COOKIE_DELIVERY_WINDOW_MS;
    setTimeout(remove, COOKIE_DELIVERY_WINDOW_MS);
    return tokens;
  } catch (err) {
    remove();
    throw err;
  }
}

/** Logout may itself arrive with the cookies that preceded a rotation. */
export async function takeRotatedTokensForLogout(token: string | undefined) {
  if (!token) return;
  const flights = getRefreshFlightMap();
  const pending = flights.get(token);
  for (const [key, flight] of flights) {
    if (key === token || flight.successor === token) flights.delete(key);
  }
  return pending?.promise.catch(() => undefined);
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
