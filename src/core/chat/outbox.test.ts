import { describe, expect, it } from "vitest";
import { computeBackoffDelayMs, MemoryOutboxStore } from "./outbox";

describe("MemoryOutboxStore & backoff", () => {
  it("queues, updates, lists, and removes entries strictly in memory", () => {
    const store = new MemoryOutboxStore();
    store.enqueue({
      clientMsgId: "m1",
      conversationId: "c1",
      buildFormData: () => new FormData(),
      status: "queued",
      attempts: 0,
      nextAttemptAt: 0,
    });
    expect(store.list()).toHaveLength(1);
    store.update("m1", { status: "sending", attempts: 1 });
    expect(store.get("m1")?.attempts).toBe(1);
    store.remove("m1");
    expect(store.list()).toHaveLength(0);
  });

  it("computes bounded exponential backoff", () => {
    expect(computeBackoffDelayMs(0)).toBe(1000);
    expect(computeBackoffDelayMs(1)).toBe(2000);
    expect(computeBackoffDelayMs(3)).toBe(8000);
    expect(computeBackoffDelayMs(10)).toBe(16000);
  });
});
