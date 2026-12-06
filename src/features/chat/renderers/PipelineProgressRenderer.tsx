"use client";

import * as React from "react";
import { CheckCircle2, Circle, Loader2, SkipForward } from "lucide-react";
import { useTranslations } from "next-intl";
import type { MessagePart } from "@/core/api/schemas";
import type { MessageRendererProps } from "./registry";

type PipelinePart = Extract<MessagePart, { kind: "pipeline_progress" }>;

export function PipelineProgressRenderer({
  part,
}: MessageRendererProps<PipelinePart>): React.ReactElement {
  const t = useTranslations();

  const translateStep = (labelKey: string, fallbackId: string) => {
    try {
      return t(labelKey);
    } catch {
      return fallbackId;
    }
  };

  return (
    <div className="rounded-xl border border-border-subtle bg-surface-muted/60 p-3 space-y-2">
      <ul className="space-y-1.5 text-xs">
        {part.steps.map((step) => (
          <li key={step.id} className="flex items-center gap-2">
            {step.state === "done" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            ) : step.state === "active" ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
            ) : step.state === "skipped" ? (
              <SkipForward className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
            ) : (
              <Circle className="h-4 w-4 shrink-0 text-border-strong" aria-hidden="true" />
            )}
            <span
              className={
                step.state === "active"
                  ? "font-semibold text-ink"
                  : step.state === "done"
                    ? "text-ink-secondary"
                    : "text-ink-muted"
              }
            >
              {translateStep(step.labelKey, step.id)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
