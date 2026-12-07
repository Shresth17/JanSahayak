import type { ChatMessage, MessageDeliveryStatus, PipelineStep, TraceStage } from "@/core/api/schemas";

export interface LocalChatMessage extends ChatMessage {
  uploadPercent?: number;
  errorMessageKey?: string;
}

export interface ClarifierTarget {
  messageId: string;
  interruptId: string;
  slot: string;
  question: string;
  question_i18n?: Record<string, string>;
  quickReplies?: string[];
}

export interface TraceRecord {
  id: string;
  runId: string;
  trace: TraceStage;
  at: string;
}

export type ThreadDeliveryUpdate = {
  clientMsgId: string;
  status: MessageDeliveryStatus;
  uploadPercent?: number;
  errorMessageKey?: string;
};

export type PipelineStepUpdate = {
  messageId: string;
  steps: PipelineStep[];
};
