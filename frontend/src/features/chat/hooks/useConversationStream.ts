"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { defaultChatTransport, type ChatTransport } from "@/core/chat/transport";
import { useChatStore } from "../stores/chatStore";

export function useConversationStream(
  conversationId: string | undefined,
  transport: ChatTransport = defaultChatTransport,
) {
  const queryClient = useQueryClient();
  const [nextCursor, setNextCursor] = React.useState<string | undefined>(undefined);
  const [isLoadingOlder, setIsLoadingOlder] = React.useState(false);

  const setHistory = useChatStore((s) => s.setHistory);
  const reconcileMessage = useChatStore((s) => s.reconcileMessage);
  const applyPipeline = useChatStore((s) => s.applyPipeline);
  const addTrace = useChatStore((s) => s.addTrace);
  const setConnectionState = useChatStore((s) => s.setConnectionState);

  const initialQuery = useQuery({
    queryKey: ["conversation-messages", conversationId ?? "none"],
    enabled: Boolean(conversationId),
    queryFn: async () => {
      const res = await transport.history(conversationId!);
      setHistory(conversationId!, res.items);
      setNextCursor(res.next_cursor);
      return res;
    },
    staleTime: 0,
    refetchOnMount: "always",
  });

  React.useEffect(() => {
    if (!conversationId) return;

    const unsubscribe = transport.subscribe(conversationId, {
      onConnectionState: (state) => {
        setConnectionState(conversationId, state);
      },
      onPollMessages: (res) => {
        setHistory(conversationId, res.items);
      },
      onEvent: (event) => {
        if (event.type === "message" || event.type === "status_update") {
          reconcileMessage(conversationId, event.message);
          if (event.message.role === "agent" && event.message.status === "delivered") {
            void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          }
        } else if (event.type === "pipeline_step") {
          applyPipeline(conversationId, event.message_id, event.steps);
        } else if (event.type === "trace") {
          addTrace(conversationId, {
            id: event.id,
            runId: event.run_id,
            trace: event.trace,
            at: new Date().toISOString(),
          });
        } else if (event.type === "error") {
          reconcileMessage(conversationId, {
            id: event.id,
            conversation_id: conversationId,
            role: "agent",
            created_at: new Date().toISOString(),
            status: "delivered",
            parts: [
              {
                kind: "error",
                code: event.code,
                message: event.message,
                retryable: event.retryable,
              },
            ],
          });
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [
    conversationId,
    transport,
    setHistory,
    reconcileMessage,
    applyPipeline,
    addTrace,
    setConnectionState,
    queryClient,
  ]);

  const loadOlder = React.useCallback(async () => {
    if (!conversationId || !nextCursor || isLoadingOlder) return;
    setIsLoadingOlder(true);
    try {
      const res = await transport.history(conversationId, nextCursor);
      setHistory(conversationId, res.items);
      setNextCursor(res.next_cursor);
    } finally {
      setIsLoadingOlder(false);
    }
  }, [conversationId, nextCursor, isLoadingOlder, transport, setHistory]);

  return {
    hasOlder: Boolean(nextCursor),
    isLoadingHistory: initialQuery.isLoading || isLoadingOlder,
    loadOlder,
  };
}
