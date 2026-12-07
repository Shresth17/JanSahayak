"use client";

import * as React from "react";
import type { MessagePart } from "@/core/api/schemas";
import { AudioPartRenderer } from "./AudioPartRenderer";
import { ClarifierPartRenderer } from "./ClarifierPartRenderer";
import { DocumentPartRenderer } from "./DocumentPartRenderer";
import { ErrorPartRenderer } from "./ErrorPartRenderer";
import { ImagePartRenderer } from "./ImagePartRenderer";
import { PipelineProgressRenderer } from "./PipelineProgressRenderer";
import { RedirectPartRenderer } from "./RedirectPartRenderer";
import {
  getMessageRenderer,
  registerMessageRenderer,
  setFallbackMessageRenderer,
  type MessageRendererContext,
} from "./registry";
import { ReviewPendingRenderer } from "./ReviewPendingRenderer";
import { StatusUpdateRenderer } from "./StatusUpdateRenderer";
import { TextPartRenderer } from "./TextPartRenderer";
import { TicketReceiptRenderer } from "./TicketReceiptRenderer";
import { UnknownPartRenderer } from "./UnknownPartRenderer";

let initialized = false;

export function ensureDefaultMessageRenderersRegistered(): void {
  if (initialized) return;
  initialized = true;
  setFallbackMessageRenderer(UnknownPartRenderer);
  registerMessageRenderer("text", TextPartRenderer);
  registerMessageRenderer("image", ImagePartRenderer);
  registerMessageRenderer("document", DocumentPartRenderer);
  registerMessageRenderer("audio", AudioPartRenderer);
  registerMessageRenderer("pipeline_progress", PipelineProgressRenderer);
  registerMessageRenderer("clarifier", ClarifierPartRenderer);
  registerMessageRenderer("ticket_receipt", TicketReceiptRenderer);
  registerMessageRenderer("redirect", RedirectPartRenderer);
  registerMessageRenderer("status_update", StatusUpdateRenderer);
  registerMessageRenderer("review_pending", ReviewPendingRenderer);
  registerMessageRenderer("error", ErrorPartRenderer);
}

export function MessagePartView({
  part,
  ctx,
}: {
  part: MessagePart;
  ctx: MessageRendererContext;
}): React.ReactElement | null {
  ensureDefaultMessageRenderersRegistered();
  const Renderer = getMessageRenderer(part.kind);
  if (!Renderer) return null;
  return React.createElement(Renderer, { part, ctx });
}

export {
  getMessageRenderer,
  registerCustomMessageRenderer,
  registerMessageRenderer,
  setFallbackMessageRenderer,
} from "./registry";
