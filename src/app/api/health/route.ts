import { NextResponse } from "next/server";
import { evaluateDemoGuard } from "@/core/config/env";
import { checkDemoGuardResponse } from "@/server/backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const blocked = checkDemoGuardResponse();
  if (blocked) return blocked;

  const guard = evaluateDemoGuard();
  return NextResponse.json({
    ok: true,
    backendMode: guard.backendMode,
    authMode: guard.authMode,
    demoBanner: guard.forceDemoBanner,
  });
}
