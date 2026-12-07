import { apiFetch } from "@/core/api/http";
import {
  MessagesListResponseSchema,
  SendMessageResponseSchema,
  SseEventSchema,
  type MessagesListResponse,
  type SendMessageResponse,
  type SseEvent,
} from "@/core/api/schemas";
import { defaultUploadStrategy, type UploadStrategy } from "@/core/media/upload";

export interface SendMessageOptions {
  clientMsgId: string;
  mockScenario?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface TransportSubscriptionHandlers {
  onEvent: (event: SseEvent) => void;
  onPollMessages?: (res: MessagesListResponse) => void;
  onConnectionState?: (state: "connecting" | "live" | "polling" | "closed") => void;
}

export interface ChatTransport {
  readonly id: string;
  history(conversationId: string, cursor?: string): Promise<MessagesListResponse>;
  send(
    conversationId: string,
    body: FormData,
    options: SendMessageOptions,
  ): Promise<SendMessageResponse>;
  subscribe(conversationId: string, handlers: TransportSubscriptionHandlers): () => void;
}

export class RestSseTransport implements ChatTransport {
  readonly id = "rest_sse";

  constructor(private readonly uploadStrategy: UploadStrategy = defaultUploadStrategy) {}

  async history(conversationId: string, cursor?: string): Promise<MessagesListResponse> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return apiFetch(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages${qs}`,
      MessagesListResponseSchema,
    );
  }

  async send(
    conversationId: string,
    body: FormData,
    options: SendMessageOptions,
  ): Promise<SendMessageResponse> {
    const headers: Record<string, string> = {
      "Idempotency-Key": options.clientMsgId,
    };
    if (options.mockScenario) {
      headers["X-Mock-Scenario"] = options.mockScenario;
    }
    return this.uploadStrategy.upload(
      {
        url: `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
        body,
        headers,
        onProgress: options.onProgress,
        signal: options.signal,
      },
      SendMessageResponseSchema,
    );
  }

  subscribe(conversationId: string, handlers: TransportSubscriptionHandlers): () => void {
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let consecutiveFailures = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPollingFallback = () => {
      if (disposed || pollTimer) return;
      handlers.onConnectionState?.("polling");
      const pollOnce = async () => {
        if (disposed) return;
        try {
          const res = await this.history(conversationId);
          handlers.onPollMessages?.(res);
        } catch {
          // Keep polling quietly; apiFetch handles 401 session expiry
        }
      };
      void pollOnce();
      pollTimer = setInterval(() => {
        void pollOnce();
      }, 3000);
    };

    const parseAndDispatch = (rawData: string) => {
      try {
        const parsed = SseEventSchema.safeParse(JSON.parse(rawData));
        if (parsed.success) {
          handlers.onEvent(parsed.data);
        }
      } catch {
        // Ignore malformed SSE chunks
      }
    };

    const connectSse = () => {
      if (disposed) return;
      if (typeof EventSource === "undefined") {
        startPollingFallback();
        return;
      }

      handlers.onConnectionState?.("connecting");
      const url = `/api/conversations/${encodeURIComponent(conversationId)}/events`;
      source = new EventSource(url, { withCredentials: true });

      source.onopen = () => {
        consecutiveFailures = 0;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        handlers.onConnectionState?.("live");
        void this.history(conversationId)
          .then((res) => {
            if (!disposed) handlers.onPollMessages?.(res);
          })
          .catch(() => {
            // Initial query or next event will reconcile if transient
          });
      };

      const eventNames = ["message", "pipeline_step", "status_update", "error", "trace"];
      for (const evtName of eventNames) {
        source.addEventListener(evtName, (evt: MessageEvent<string>) => {
          parseAndDispatch(evt.data);
        });
      }

      source.onmessage = (evt) => {
        parseAndDispatch(evt.data);
      };

      source.onerror = () => {
        source?.close();
        source = null;
        if (disposed) return;
        consecutiveFailures += 1;
        // Immediately enable 3s polling fallback after 2 SSE errors while backing off reconnect
        if (consecutiveFailures >= 2) {
          startPollingFallback();
        }
        const backoffMs = Math.min(30_000, 1000 * 2 ** Math.min(consecutiveFailures, 4));
        reconnectTimer = setTimeout(connectSse, backoffMs);
      };
    };

    connectSse();

    return () => {
      disposed = true;
      clearTimers();
      source?.close();
      source = null;
      handlers.onConnectionState?.("closed");
    };
  }
}

export const defaultChatTransport: ChatTransport = new RestSseTransport();
