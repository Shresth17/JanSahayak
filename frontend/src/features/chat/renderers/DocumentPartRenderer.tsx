"use client";

import * as React from "react";
import { Download, FileText } from "lucide-react";
import type { MessagePart } from "@/core/api/schemas";
import type { MessageRendererProps } from "./registry";

type DocumentPart = Extract<MessagePart, { kind: "document" }>;

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function DocumentPartRenderer({
  part,
}: MessageRendererProps<DocumentPart>): React.ReactElement {
  const sizeLabel = formatBytes(part.sizeBytes);
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-black/15 bg-black/5 px-3 py-2.5 text-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <FileText className="h-5 w-5 shrink-0 opacity-85" aria-hidden="true" />
        <div className="min-w-0">
          <p className="truncate font-semibold">{part.name}</p>
          {sizeLabel ? <p className="text-[11px] opacity-75">{sizeLabel}</p> : null}
        </div>
      </div>
      {part.url ? (
        <a
          href={part.url}
          download={part.name}
          target="_blank"
          rel="noreferrer"
          aria-label={`Download ${part.name}`}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-black/10"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
        </a>
      ) : null}
    </div>
  );
}
