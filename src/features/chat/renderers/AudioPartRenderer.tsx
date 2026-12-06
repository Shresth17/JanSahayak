"use client";

import * as React from "react";
import { Volume2 } from "lucide-react";
import type { MessagePart } from "@/core/api/schemas";
import type { MessageRendererProps } from "./registry";

type AudioPart = Extract<MessagePart, { kind: "audio" }>;

export function AudioPartRenderer({ part }: MessageRendererProps<AudioPart>): React.ReactElement {
  return (
    <div className="space-y-1.5 rounded-xl bg-black/10 p-2.5">
      <div className="flex items-center gap-2 text-xs font-medium">
        <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{Math.max(1, Math.round(part.durationMs / 1000))}s</span>
      </div>
      <audio controls preload="metadata" src={part.url} className="h-9 w-full min-w-52" />
      {part.transcript ? <p className="text-xs opacity-90">{part.transcript}</p> : null}
    </div>
  );
}
