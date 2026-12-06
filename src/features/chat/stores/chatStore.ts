"use client";

import { create } from "zustand";
import type { ChatMessage, PipelineStep } from "@/core/api/schemas";
import {
  applyPipelineSteps,
  markMessageDelivery,
  mergeHistoryMessages,
  reconcileServerMessage,
  setClarifierAnswered,
  upsertOptimisticMessage,
} from "@/core/chat/reducers";
import type { LocalChatMessage, TraceRecord } from "@/core/chat/types";

interface ChatStoreState {
  messagesByConv: Record<string, LocalChatMessage[]>;
  draftsByConv: Record<string, string>;
  tracesByConv: Record<string, TraceRecord[]>;
  connectionByConv: Record<string, "connecting" | "live" | "polling" | "closed">;
  mockScenario?: string;
  setMockScenario: (scenario?: string) => void;
  setDraft: (conversationId: string, text: string) => void;
  setHistory: (conversationId: string, incoming: ChatMessage[]) => void;
  addOptimistic: (conversationId: string, msg: LocalChatMessage) => void;
  reconcileMessage: (conversationId: string, serverMsg: ChatMessage) => void;
  updateDelivery: (
    conversationId: string,
    clientMsgId: string,
    status: LocalChatMessage["status"] & string,
    opts?: { uploadPercent?: number; errorMessageKey?: string },
  ) => void;
  applyPipeline: (conversationId: string, messageId: string, steps: PipelineStep[]) => void;
  markClarifierAnswered: (
    conversationId: string,
    interruptId: string,
    answered: boolean,
  ) => void;
  addTrace: (conversationId: string, trace: TraceRecord) => void;
  setConnectionState: (
    conversationId: string,
    state: "connecting" | "live" | "polling" | "closed",
  ) => void;
  resetAll: () => void;
}

export const useChatStore = create<ChatStoreState>((set) => ({
  messagesByConv: {},
  draftsByConv: {},
  tracesByConv: {},
  connectionByConv: {},
  mockScenario: undefined,

  setMockScenario: (mockScenario) => set({ mockScenario }),

  setDraft: (conversationId, text) =>
    set((state) => ({
      draftsByConv: { ...state.draftsByConv, [conversationId]: text },
    })),

  setHistory: (conversationId, incoming) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: mergeHistoryMessages(
          state.messagesByConv[conversationId] ?? [],
          incoming,
        ),
      },
    })),

  addOptimistic: (conversationId, msg) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: upsertOptimisticMessage(state.messagesByConv[conversationId] ?? [], msg),
      },
    })),

  reconcileMessage: (conversationId, serverMsg) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: reconcileServerMessage(
          state.messagesByConv[conversationId] ?? [],
          serverMsg,
        ),
      },
    })),

  updateDelivery: (conversationId, clientMsgId, status, opts) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: markMessageDelivery(
          state.messagesByConv[conversationId] ?? [],
          clientMsgId,
          status,
          opts,
        ),
      },
    })),

  applyPipeline: (conversationId, messageId, steps) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: applyPipelineSteps(
          state.messagesByConv[conversationId] ?? [],
          messageId,
          steps,
        ),
      },
    })),

  markClarifierAnswered: (conversationId, interruptId, answered) =>
    set((state) => ({
      messagesByConv: {
        ...state.messagesByConv,
        [conversationId]: setClarifierAnswered(
          state.messagesByConv[conversationId] ?? [],
          interruptId,
          answered,
        ),
      },
    })),

  addTrace: (conversationId, trace) =>
    set((state) => {
      const existing = state.tracesByConv[conversationId] ?? [];
      if (existing.some((t) => t.id === trace.id)) return state;
      return {
        tracesByConv: {
          ...state.tracesByConv,
          [conversationId]: [...existing, trace],
        },
      };
    }),

  setConnectionState: (conversationId, connState) =>
    set((state) => ({
      connectionByConv: { ...state.connectionByConv, [conversationId]: connState },
    })),

  resetAll: () =>
    set({
      messagesByConv: {},
      draftsByConv: {},
      tracesByConv: {},
      connectionByConv: {},
      mockScenario: undefined,
    }),
}));
