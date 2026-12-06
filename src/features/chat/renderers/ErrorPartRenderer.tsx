"use client";

import * as React from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import { Button } from "@/shared/ui/Button";
import type { MessageRendererProps } from "./registry";

type ErrorPart = Extract<MessagePart, { kind: "error" }>;

export function ErrorPartRenderer({
  part,
  ctx,
}: MessageRendererProps<ErrorPart>): React.ReactElement {
  const appT = useTranslations("app");

  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl border border-danger/30 bg-danger-soft p-3 text-sm text-danger"
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{part.message}</p>
      </div>
      {part.retryable && ctx.onRetryMessage ? (
        <Button size="sm" variant="outline" onClick={ctx.onRetryMessage} className="self-start">
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          <span>{appT("retry")}</span>
        </Button>
      ) : null}
    </div>
  );
}
