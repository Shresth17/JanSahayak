"use client";

import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";

export function OfficerPortalLink(): React.ReactElement {
  const t = useTranslations("nav");

  return (
    <Link
      href="/official"
      className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
      {t("officerLogin")}
    </Link>
  );
}
