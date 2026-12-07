export type OutboxEntryStatus = "queued" | "sending" | "failed";

export interface OutboxEntry {
  clientMsgId: string;
  conversationId: string;
  buildFormData: () => FormData;
  status: OutboxEntryStatus;
  attempts: number;
  nextAttemptAt: number;
  mockScenario?: string;
}

export interface OutboxStore {
  readonly id: string;
  enqueue(entry: OutboxEntry): void;
  get(clientMsgId: string): OutboxEntry | undefined;
  list(): OutboxEntry[];
  update(clientMsgId: string, patch: Partial<OutboxEntry>): void;
  remove(clientMsgId: string): void;
  clear(): void;
}

/**
 * P1 in-memory OutboxStore (zero PII written to disk/localStorage/IndexedDB).
 * P2 seam: replace with IndexedDbOutboxStore + Service Worker Background Sync.
 */
export class MemoryOutboxStore implements OutboxStore {
  readonly id = "memory";
  private readonly entries = new Map<string, OutboxEntry>();

  enqueue(entry: OutboxEntry): void {
    this.entries.set(entry.clientMsgId, entry);
  }

  get(clientMsgId: string): OutboxEntry | undefined {
    return this.entries.get(clientMsgId);
  }

  list(): OutboxEntry[] {
    return Array.from(this.entries.values());
  }

  update(clientMsgId: string, patch: Partial<OutboxEntry>): void {
    const existing = this.entries.get(clientMsgId);
    if (!existing) return;
    this.entries.set(clientMsgId, { ...existing, ...patch });
  }

  remove(clientMsgId: string): void {
    this.entries.delete(clientMsgId);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function computeBackoffDelayMs(attempt: number): number {
  const clamped = Math.min(4, Math.max(0, attempt));
  return 1000 * 2 ** clamped;
}

export const memoryOutboxStore = new MemoryOutboxStore();
