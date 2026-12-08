import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { AppError } from "@/core/api/errors";
import { inferRoleFromDepartment, type OfficialPortalRole } from "@/core/official/portals";
import { OFFICIAL_COOKIE_MAX_AGE_S, OFFICIAL_COOKIE_NAME } from "@/core/session/cookies";

export const OfficialLoginRequestSchema = z.object({
  operator_id: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  passcode: z.string().trim().min(4).max(64),
  department: z.string().trim().max(120).optional(),
});

export interface OfficialSession {
  operator_id: string;
  department: string;
  role: OfficialPortalRole;
  exp: number;
}

interface OfficialRateEntry {
  count: number;
  resetAt: number;
}

declare global {
  var __janSahayakOfficialSecret: string | undefined;
  var __janSahayakOfficialRates: Map<string, OfficialRateEntry> | undefined;
}

function getOfficialSecret(): string {
  const envSecret = process.env.OFFICIAL_AUTH_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!globalThis.__janSahayakOfficialSecret) {
    globalThis.__janSahayakOfficialSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalThis.__janSahayakOfficialSecret;
}

function getRateMap(): Map<string, OfficialRateEntry> {
  if (!globalThis.__janSahayakOfficialRates) {
    globalThis.__janSahayakOfficialRates = new Map();
  }
  return globalThis.__janSahayakOfficialRates;
}

function getExpectedPasscode(): string {
  const configured = process.env.OFFICIAL_PASSCODE?.trim();
  return configured && configured.length >= 4 ? configured : "1076";
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac("sha256", getOfficialSecret())
    .update(encodedPayload)
    .digest("base64url");
}

export function createOfficialToken(params: {
  operatorId: string;
  department?: string;
}): { token: string; session: OfficialSession } {
  const department = params.department?.trim() || "ALL";
  const session: OfficialSession = {
    operator_id: params.operatorId,
    department,
    role: inferRoleFromDepartment(department),
    exp: Math.floor(Date.now() / 1000) + OFFICIAL_COOKIE_MAX_AGE_S,
  };
  const encoded = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
  const sig = signPayload(encoded);
  return { token: `${encoded}.${sig}`, session };
}

export function verifyOfficialToken(token: string | undefined): OfficialSession | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = signPayload(encoded);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as OfficialSession;
    if (!parsed.operator_id || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    const dept = parsed.department || "ALL";
    return {
      operator_id: parsed.operator_id,
      department: dept,
      role: parsed.role ?? inferRoleFromDepartment(dept),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function authenticateOfficialLogin(
  input: z.infer<typeof OfficialLoginRequestSchema>,
  clientIp: string,
): { token: string; session: OfficialSession } {
  const rates = getRateMap();
  const key = `official:${clientIp}:${input.operator_id.toUpperCase()}`;
  const now = Date.now();
  const existing = rates.get(key);
  if (existing && existing.resetAt > now && existing.count >= 5) {
    throw new AppError({
      status: 429,
      code: "AUTH_RATE_LIMITED",
      messageKey: "errors.rateLimited",
      retryAfterS: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    });
  }

  const production = process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_IN_PROD !== "true";
  const accounts = production ? z.record(z.string(), z.object({ passcode:z.string().min(8), department:z.string().min(1) }))
    .parse(JSON.parse(process.env.OFFICIAL_ACCOUNTS_JSON || "{}")) : {};
  const account = accounts[input.operator_id];
  const expected = production ? account?.passcode ?? "" : getExpectedPasscode();
  const gotBuf = Buffer.from(input.passcode, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  const valid = (!production || Boolean(account && (!input.department || input.department === account.department))) && gotBuf.length === expBuf.length && crypto.timingSafeEqual(gotBuf, expBuf);

  if (!valid) {
    const count = existing && existing.resetAt > now ? existing.count + 1 : 1;
    rates.set(key, { count, resetAt: now + 60_000 });
    throw new AppError({
      status: 401,
      code: "AUTH_INVALID_CREDENTIALS",
      messageKey: "official.invalidCredentials",
      message: "Invalid Official ID or passcode",
    });
  }

  rates.delete(key);
  return createOfficialToken({
    operatorId: input.operator_id,
    department: account?.department ?? input.department,
  });
}

export function requireOfficialSession(req: NextRequest): OfficialSession {
  const token = req.cookies.get(OFFICIAL_COOKIE_NAME)?.value;
  const session = verifyOfficialToken(token);
  if (!session) {
    throw new AppError({
      status: 401,
      code: "AUTH_SESSION_EXPIRED",
      messageKey: "errors.authSessionExpired",
      message: "Official session required",
    });
  }
  return session;
}
