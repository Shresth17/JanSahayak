"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";

export default function GlobalErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errors");
  const appT = useTranslations("app");

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
      <Card>
        <CardHeader>
          <h1 className="text-lg font-bold text-danger">{t("server")}</h1>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button onClick={reset} className="w-full">
            {appT("retry")}
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
