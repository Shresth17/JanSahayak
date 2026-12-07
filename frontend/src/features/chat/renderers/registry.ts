import * as React from "react";
import type { GeoPoint, MessagePart } from "@/core/api/schemas";

export interface MessageRendererContext {
  conversationId: string;
  messageId: string;
  isCitizen: boolean;
  showEta?: boolean;
  browserTts?: boolean;
  onQuickReply?: (
    text: string,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
  onShareLocation?: (
    geo: GeoPoint,
    interruptMeta: { messageId: string; interruptId: string; slot: string },
  ) => void;
  onRetryMessage?: () => void;
}

export interface MessageRendererProps<TPart extends MessagePart = MessagePart> {
  part: TPart;
  ctx: MessageRendererContext;
}

export type MessagePartComponent<TPart extends MessagePart = MessagePart> = React.ComponentType<
  MessageRendererProps<TPart>
>;

const rendererRegistry = new Map<string, MessagePartComponent>();
let fallbackRenderer: MessagePartComponent | null = null;

export function registerMessageRenderer<K extends MessagePart["kind"]>(
  kind: K,
  Component: MessagePartComponent<Extract<MessagePart, { kind: K }>>,
): void {
  rendererRegistry.set(kind, Component as MessagePartComponent);
}

export function registerCustomMessageRenderer(
  kind: string,
  Component: MessagePartComponent,
): void {
  rendererRegistry.set(kind, Component);
}

export function setFallbackMessageRenderer(Component: MessagePartComponent): void {
  fallbackRenderer = Component;
}

export function getMessageRenderer(kind: string): MessagePartComponent | null {
  return rendererRegistry.get(kind) ?? fallbackRenderer;
}
