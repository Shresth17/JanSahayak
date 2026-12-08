import crypto from "node:crypto";
import type {
  ChatMessage,
  ConversationSummary,
  GeoOption,
  NotificationPrefs,
  PortalNotification,
  SendMessageResponse,
  SseEvent,
  TicketDetail,
} from "@/core/api/schemas";
import type { MockCartridgeId } from "./configs";

export interface MockUserRow {
  id: string;
  phone_e164: string;
  display_name?: string;
  preferred_locale: string;
  preferred_voice_locale: string;
  default_location: Record<string, string>;
  profile_extra: Record<string, string>;
  consent_version?: string;
  consent_at?: string;
  notification_prefs: NotificationPrefs;
  created_at: string;
  last_login_at?: string;
}

export interface MockAccessTokenRecord {
  userId: string;
  expiresAt: number;
}

export interface MockRefreshTokenRecord {
  userId: string;
  familyId: string;
  expiresAt: number;
  revoked: boolean;
}

export interface MockRateLimitEntry {
  count: number;
  resetAt: number;
}

export interface MockInterruptRecord {
  interruptId: string;
  conversationId: string;
  messageId: string;
  slot: string;
  resolved: boolean;
  resolvedAt?: string;
  originalPrompt: string;
}

export interface MockStore {
  users: Map<string, MockUserRow>;
  userIdByPhone: Map<string, string>;
  accessTokens: Map<string, MockAccessTokenRecord>;
  refreshTokens: Map<string, MockRefreshTokenRecord>;
  rateLimits: Map<string, MockRateLimitEntry>;
  conversations: Map<string, { ownerUserId: string; summary: ConversationSummary }>;
  messages: Map<string, ChatMessage[]>;
  tickets: Map<string, { ownerUserId: string; detail: TicketDetail }>;
  reportClosures: Map<string, { closed_at?: string; closed_by?: string; resolution_notes?: string; review_started_at?: string; review_started_by?: string }>;
  interrupts: Map<string, MockInterruptRecord>;
  idempotency: Map<string, SendMessageResponse>;
  sseSubscribers: Map<string, Set<(event: SseEvent) => void>>;
  agentThreadIdByConv: Map<string, string>;
  notifications: Map<string, PortalNotification[]>;
  activeCartridgeId: MockCartridgeId;
  geoData: {
    district: GeoOption[];
    blockByDistrict: Record<string, GeoOption[]>;
    region: GeoOption[];
  };
}

declare global {
  var __janSahayakMock: MockStore | undefined;
}

function createInitialMockStore(): MockStore {
  return {
    users: new Map(),
    userIdByPhone: new Map(),
    accessTokens: new Map(),
    refreshTokens: new Map(),
    rateLimits: new Map(),
    conversations: new Map(),
    messages: new Map(),
    tickets: new Map(),
    reportClosures: new Map(),
    interrupts: new Map(),
    idempotency: new Map(),
    sseSubscribers: new Map(),
    agentThreadIdByConv: new Map(),
    notifications: new Map(),
    activeCartridgeId: "up-jansunwai-1076",
    geoData: {
      district: [
        { id: "lucknow", label: "Lucknow" },
        { id: "varanasi", label: "Varanasi" },
        { id: "prayagraj", label: "Prayagraj" },
        { id: "ayodhya", label: "Ayodhya" },
      ],
      blockByDistrict: {
        lucknow: [
          { id: "lko-chinhat", label: "Chinhat" },
          { id: "lko-bakshi", label: "Bakshi Ka Talab" },
          { id: "lko-sarojini", label: "Sarojini Nagar" },
        ],
        varanasi: [
          { id: "vns-kashi", label: "Kashi Vidyapeeth" },
          { id: "vns-cholapur", label: "Cholapur" },
          { id: "vns-pindra", label: "Pindra" },
        ],
        prayagraj: [
          { id: "prg-phulpur", label: "Phulpur" },
          { id: "prg-soraon", label: "Soraon" },
        ],
        ayodhya: [
          { id: "ayd-sohawal", label: "Sohawal" },
          { id: "ayd-bikapur", label: "Bikapur" },
        ],
      },
      region: [
        { id: "north-india", label: "North Region" },
        { id: "west-india", label: "West Region" },
        { id: "south-india", label: "South Region" },
        { id: "east-india", label: "East Region" },
      ],
    },
  };
}

export function getMockStore(): MockStore {
  if (!globalThis.__janSahayakMock) {
    globalThis.__janSahayakMock = createInitialMockStore();
  }
  globalThis.__janSahayakMock.reportClosures ??= new Map();
  return globalThis.__janSahayakMock;
}

export function resetMockStore(): void {
  globalThis.__janSahayakMock = createInitialMockStore();
}

export function maskPhoneE164(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  const tail = digits.slice(-4);
  return `+91 ••••• •${tail}`;
}

/**
 * Server-only demo credential verifier.
 * Constant-time comparison against the last 4 digits of the E.164 phone number.
 */
export function verify_demo_credential(phoneE164: string, accessCode: string): boolean {
  const expected = phoneE164.slice(-4);
  if (expected.length !== 4 || accessCode.length !== 4) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(accessCode, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Broadcasts an SSE event to all active listeners subscribed to `conversationId`.
 */
export function emitStoreSseEvent(conversationId: string, event: SseEvent): void {
  const store = getMockStore();
  const subscribers = store.sseSubscribers.get(conversationId);
  if (!subscribers) return;
  for (const listener of subscribers) {
    try {
      listener(event);
    } catch {
      // Ignore closed stream listener errors
    }
  }
}
