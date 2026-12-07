"use client";

import * as React from "react";
import type { MessagePart } from "@/core/api/schemas";
import type { MessageRendererProps } from "./registry";

type ImagePart = Extract<MessagePart, { kind: "image" }>;

export function ImagePartRenderer({ part }: MessageRendererProps<ImagePart>): React.ReactElement {
  return (
    <div className="overflow-hidden rounded-xl border border-black/10 bg-black/5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={part.url}
        alt="Attached photo"
        width={part.width}
        height={part.height}
        className="max-h-64 w-full object-cover"
      />
    </div>
  );
}
