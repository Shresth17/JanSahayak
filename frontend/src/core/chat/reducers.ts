import { isMessagePartKind, type ChatMessage, type MessageDeliveryStatus, type PipelineStep } from "@/core/api/schemas";
import type { ClarifierTarget, LocalChatMessage } from "./types";

export function mergeHistoryMessages(
  existing: LocalChatMessage[],
  incoming: ChatMessage[],
): LocalChatMessage[] {
  const byId = new Map<string, LocalChatMessage>();
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  for (const item of existing) {
    // Keep queued/uploading/failed optimistic items that have not resolved on the server yet
    if (
      item.client_msg_id &&
      (item.status === "queued" || item.status === "uploading" || item.status === "failed")
    ) {
      const serverMatch = incoming.find((inc) => inc.client_msg_id === item.client_msg_id);
      if (!serverMatch) {
        byId.set(item.id, item);
      }
      continue;
    }
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function upsertOptimisticMessage(
  messages: LocalChatMessage[],
  optimistic: LocalChatMessage,
): LocalChatMessage[] {
  const idx = messages.findIndex(
    (m) =>
      m.id === optimistic.id ||
      (optimistic.client_msg_id && m.client_msg_id === optimistic.client_msg_id),
  );
  if (idx === -1) {
    return [...messages, optimistic];
  }
  const next = [...messages];
  next[idx] = optimistic;
  return next;
}

export function reconcileServerMessage(
  messages: LocalChatMessage[],
  serverMessage: ChatMessage,
): LocalChatMessage[] {
  const idx = messages.findIndex(
    (m) =>
      m.id === serverMessage.id ||
      (serverMessage.client_msg_id && m.client_msg_id === serverMessage.client_msg_id),
  );
  if (idx === -1) {
    return [...messages, serverMessage].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  const next = [...messages];
  next[idx] = { ...serverMessage, uploadPercent: 100 };
  return next;
}

export function applyPipelineSteps(
  messages: LocalChatMessage[],
  messageId: string,
  steps: PipelineStep[],
): LocalChatMessage[] {
  return messages.map((msg) => {
    if (msg.id !== messageId) return msg;
    const hasProgress = msg.parts.some((p) => p.kind === "pipeline_progress");
    const nextParts = hasProgress
      ? msg.parts.map((p) => (p.kind === "pipeline_progress" ? { ...p, steps } : p))
      : [...msg.parts, { kind: "pipeline_progress" as const, steps }];
    const allDone = steps.every((s) => s.state === "done" || s.state === "skipped");
    const nextStatus = allDone
      ? "delivered"
      : msg.status === "delivered"
        ? "delivered"
        : "processing";
    return {
      ...msg,
      status: nextStatus,
      parts: nextParts,
    };
  });
}

export function markMessageDelivery(
  messages: LocalChatMessage[],
  clientMsgId: string,
  status: MessageDeliveryStatus,
  options?: { uploadPercent?: number; errorMessageKey?: string },
): LocalChatMessage[] {
  return messages.map((msg) => {
    if (msg.client_msg_id !== clientMsgId && msg.id !== clientMsgId) return msg;
    return {
      ...msg,
      status,
      ...(options?.uploadPercent !== undefined ? { uploadPercent: options.uploadPercent } : {}),
      ...(options?.errorMessageKey !== undefined
        ? { errorMessageKey: options.errorMessageKey }
        : { errorMessageKey: undefined }),
    };
  });
}

export function setClarifierAnswered(
  messages: LocalChatMessage[],
  interruptId: string,
  answered: boolean,
): LocalChatMessage[] {
  return messages.map((msg) => {
    const hasMatch = msg.parts.some(
      (p) => isMessagePartKind(p, "clarifier") && p.interruptId === interruptId,
    );
    if (!hasMatch) return msg;
    return {
      ...msg,
      parts: msg.parts.map((p) =>
        isMessagePartKind(p, "clarifier") && p.interruptId === interruptId
          ? { ...p, answered }
          : p,
      ),
    };
  });
}

export function findLatestUnansweredClarifier(
  messages: LocalChatMessage[],
): ClarifierTarget | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    for (const part of msg.parts) {
      if (isMessagePartKind(part, "clarifier") && !part.answered) {
        return {
          messageId: msg.id,
          interruptId: part.interruptId,
          slot: part.slot,
          question: part.question,
          question_i18n: part.question_i18n,
          quickReplies: part.quickReplies,
        };
      }
    }
  }
  return null;
}
