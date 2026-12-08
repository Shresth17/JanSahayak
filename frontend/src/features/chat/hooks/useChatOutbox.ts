"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AppError } from "@/core/api/errors";
import { computeBackoffDelayMs, memoryOutboxStore } from "@/core/chat/outbox";
import { defaultChatTransport } from "@/core/chat/transport";
import { useChatStore } from "../stores/chatStore";

export function useChatOutbox(onConflictError?: (key: string) => void) {
  const queryClient = useQueryClient();
  const [isOnline, setIsOnline] = React.useState(
    typeof navigator === "undefined" ? true : navigator.onLine,
  );

  const reconcileMessage = useChatStore((s) => s.reconcileMessage);
  const updateDelivery = useChatStore((s) => s.updateDelivery);
  const markClarifierAnswered = useChatStore((s) => s.markClarifierAnswered);

  const abortControllersRef = React.useRef<Map<string, AbortController>>(new Map());
  const retryTimersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const processOutboxRef = React.useRef<
    ((clientMsgId: string, replyInterruptId?: string) => Promise<void>) | null
  >(null);

  const processOutboxEntry = React.useCallback(
    async (clientMsgId: string, replyInterruptId?: string) => {
      const entry = memoryOutboxStore.get(clientMsgId);
      if (!entry) return;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        memoryOutboxStore.update(clientMsgId, { status: "queued" });
        updateDelivery(entry.conversationId, clientMsgId, "queued");
        return;
      }

      const controller = new AbortController();
      abortControllersRef.current.set(clientMsgId, controller);
      memoryOutboxStore.update(clientMsgId, { status: "sending" });
      updateDelivery(entry.conversationId, clientMsgId, "uploading", { uploadPercent: 10 });

      try {
        const res = await defaultChatTransport.send(entry.conversationId, entry.buildFormData(), {
          clientMsgId,
          mockScenario: entry.mockScenario,
          signal: controller.signal,
          onProgress: (pct) => {
            updateDelivery(entry.conversationId, clientMsgId, pct >= 100 ? "processing" : "uploading", {
              uploadPercent: pct,
            });
          },
        });
        memoryOutboxStore.remove(clientMsgId);
        abortControllersRef.current.delete(clientMsgId);
        reconcileMessage(entry.conversationId, res.user_message);
        void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        void queryClient.invalidateQueries({ queryKey: ["citizen-notifications"] });
        void queryClient.invalidateQueries({
          queryKey: ["conversation-messages", entry.conversationId],
        });
      } catch (err) {
        abortControllersRef.current.delete(clientMsgId);
        const appErr = err instanceof AppError ? err : null;

        if (appErr?.code === "INTERRUPT_ALREADY_RESOLVED") {
          memoryOutboxStore.remove(clientMsgId);
          updateDelivery(entry.conversationId, clientMsgId, "failed", {
            errorMessageKey: "chat.clarifierAlreadyResolved",
          });
          onConflictError?.("chat.clarifierAlreadyResolved");
          const refreshed = await defaultChatTransport.history(entry.conversationId);
          useChatStore.getState().setHistory(entry.conversationId, refreshed.items);
          return;
        }

        if (appErr?.code === "ABORTED") {
          memoryOutboxStore.remove(clientMsgId);
          updateDelivery(entry.conversationId, clientMsgId, "failed", {
            errorMessageKey: "app.cancel",
          });
          if (replyInterruptId) {
            markClarifierAnswered(entry.conversationId, replyInterruptId, false);
          }
          return;
        }

        const nextAttempt = entry.attempts + 1;
        const isRetryable =
          !appErr || appErr.status === 0 || appErr.status === 429 || appErr.status >= 500;
        if (isRetryable && nextAttempt <= 3) {
          const delayMs = appErr?.retryAfterS
            ? appErr.retryAfterS * 1000
            : computeBackoffDelayMs(nextAttempt);
          memoryOutboxStore.update(clientMsgId, {
            status: "queued",
            attempts: nextAttempt,
            nextAttemptAt: Date.now() + delayMs,
          });
          updateDelivery(entry.conversationId, clientMsgId, "queued");
          const timer = setTimeout(() => {
            retryTimersRef.current.delete(clientMsgId);
            void processOutboxRef.current?.(clientMsgId, replyInterruptId);
          }, delayMs);
          retryTimersRef.current.set(clientMsgId, timer);
          return;
        }

        memoryOutboxStore.update(clientMsgId, { status: "failed", attempts: nextAttempt });
        if (appErr?.status === 404) {
          // A thread can disappear after it was opened. Recheck its history
          // before offering another send to the same address.
          void queryClient.invalidateQueries({
            queryKey: ["conversation-messages", entry.conversationId],
            exact: true,
          });
        }
        updateDelivery(entry.conversationId, clientMsgId, "failed", {
          errorMessageKey: appErr?.messageKey ?? "errors.network",
        });
        if (replyInterruptId) {
          markClarifierAnswered(entry.conversationId, replyInterruptId, false);
        }
      }
    },
    [markClarifierAnswered, onConflictError, queryClient, reconcileMessage, updateDelivery],
  );

  React.useEffect(() => {
    processOutboxRef.current = processOutboxEntry;
  }, [processOutboxEntry]);

  React.useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      for (const entry of memoryOutboxStore.list()) {
        if (entry.status === "queued") {
          void processOutboxRef.current?.(entry.clientMsgId);
        }
      }
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const timers = retryTimersRef.current;
    const aborters = abortControllersRef.current;
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      for (const timer of timers.values()) clearTimeout(timer);
      for (const ctrl of aborters.values()) ctrl.abort();
    };
  }, []);

  const cancelUpload = React.useCallback((clientMsgId: string) => {
    abortControllersRef.current.get(clientMsgId)?.abort();
  }, []);

  return {
    isOnline,
    processOutboxEntry,
    cancelUpload,
  };
}
