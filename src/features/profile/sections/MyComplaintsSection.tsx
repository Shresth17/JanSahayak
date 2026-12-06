"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/core/api/http";
import { TicketsListResponseSchema } from "@/core/api/schemas";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import type { ProfileSectionProps } from "../registry";

export function MyComplaintsSection(_props: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const { data } = useQuery({
    queryKey: ["tickets", "all"],
    queryFn: () => apiFetch("/api/tickets", TicketsListResponseSchema),
  });

  const count = data?.items.length ?? 0;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <Badge variant="info">{count}</Badge>
        <span className="text-sm text-ink-secondary">{t("sections.complaints")}</span>
      </div>
      <Button asChild variant="outline" size="md">
        <Link href="/complaints">
          <span>{t("openComplaints")}</span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </Button>
    </div>
  );
}
