import { describe, expect, it } from "vitest";
import { MessagePartSchema } from "@/core/api/schemas";
import {
  applyPipelineSteps,
  findLatestUnansweredClarifier,
  reconcileServerMessage,
  setClarifierAnswered,
  upsertOptimisticMessage,
} from "./reducers";
import type { LocalChatMessage } from "./types";

describe("chat reducers & idempotent reconciliation", () => {
  it("reconciles optimistic message by client_msg_id without duplication", () => {
    const optimistic: LocalChatMessage = {
      id: "local_abc",
      conversation_id: "c1",
      role: "citizen",
      client_msg_id: "abc",
      created_at: "2026-12-06T10:00:00.000Z",
      status: "uploading",
      parts: [{ kind: "text", text: "Water outage" }],
    };

    const withOptimistic = upsertOptimisticMessage([], optimistic);
    const reconciled = reconcileServerMessage(withOptimistic, {
      id: "srv_1",
      conversation_id: "c1",
      role: "citizen",
      client_msg_id: "abc",
      created_at: "2026-12-06T10:00:01.000Z",
      status: "delivered",
      parts: [{ kind: "text", text: "Water outage" }],
    });

    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.id).toBe("srv_1");
    expect(reconciled[0]?.status).toBe("delivered");
  });

  it("updates pipeline progress steps and clarifier answered state", () => {
    const base: LocalChatMessage[] = [
      {
        id: "m_pipe",
        conversation_id: "c1",
        role: "agent",
        created_at: "2026-12-06T10:00:02.000Z",
        status: "processing",
        parts: [{ kind: "pipeline_progress", steps: [] }],
      },
      {
        id: "m_clar",
        conversation_id: "c1",
        role: "agent",
        created_at: "2026-12-06T10:00:03.000Z",
        status: "delivered",
        parts: [
          {
            kind: "clarifier",
            interruptId: "int_1",
            slot: "location",
            question: "Which area?",
            answered: false,
          },
        ],
      },
    ];

    const updatedPipe = applyPipelineSteps(base, "m_pipe", [
      { id: "privacy", labelKey: "chat.pipeline.privacy", state: "done" },
    ]);
    expect(updatedPipe[0]?.status).toBe("delivered");

    expect(findLatestUnansweredClarifier(updatedPipe)?.interruptId).toBe("int_1");
    const answered = setClarifierAnswered(updatedPipe, "int_1", true);
    expect(findLatestUnansweredClarifier(answered)).toBeNull();
  });

  it("parses unknown future MessagePart kinds safely at the Zod boundary", () => {
    const unknownPart = MessagePartSchema.parse({
      kind: "future_widget_v2",
      payload: { x: 1 },
    });
    expect(unknownPart.kind).toBe("future_widget_v2");
  });
});
