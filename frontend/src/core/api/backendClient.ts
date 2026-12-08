import type {
  ConversationsListResponse,
  ConversationSummary,
  GeoOption,
  InspectorSnapshot,
  LoginRequest,
  LoginResponse,
  MePatch,
  MeResponse,
  MessagesListResponse,
  NotificationsListResponse,
  PortalConfig,
  SendMessageResponse,
  TicketDetail,
  TicketsListResponse,
} from "./schemas";

export interface AuthTokenPair {
  access_token: string;
  refresh_token: string;
  expires_in_s: number;
}

export interface BackendLoginResult extends LoginResponse {
  tokens: AuthTokenPair;
}

export type MultipartPayload =
  | FormData
  | {
      stream: ReadableStream<Uint8Array>;
      contentType: string;
    };

export interface BackendRequestContext {
  clientIp?: string;
  locale?: string;
  mockScenario?: string;
  mockCartridge?: string;
  idempotencyKey?: string;
  lastEventId?: string;
  includeTraces?: boolean;
  signal?: AbortSignal;
}

export interface BackendClient {
  login(input: LoginRequest, ctx: BackendRequestContext): Promise<BackendLoginResult>;
  refresh(refreshToken: string, ctx: BackendRequestContext): Promise<AuthTokenPair>;
  logout(
    refreshToken: string | undefined,
    ctx: BackendRequestContext,
    opts?: { all?: boolean; accessToken?: string },
  ): Promise<void>;

  getPortalConfig(ctx: BackendRequestContext): Promise<PortalConfig>;
  getGeoOptions(
    levelId: string,
    parentId: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<GeoOption[]>;

  getMe(accessToken: string, ctx: BackendRequestContext): Promise<MeResponse>;
  updateMe(accessToken: string, patch: MePatch, ctx: BackendRequestContext): Promise<MeResponse>;
  exportMe(accessToken: string, ctx: BackendRequestContext): Promise<Record<string, unknown>>;
  deleteMe(accessToken: string, ctx: BackendRequestContext): Promise<void>;

  listConversations(
    accessToken: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<ConversationsListResponse>;
  createConversation(
    accessToken: string,
    title: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<{ conversation: ConversationSummary }>;
  listMessages(
    accessToken: string,
    conversationId: string,
    cursor: string | undefined,
    ctx: BackendRequestContext,
  ): Promise<MessagesListResponse>;
  sendMessage(
    accessToken: string,
    conversationId: string,
    body: MultipartPayload,
    ctx: BackendRequestContext,
  ): Promise<SendMessageResponse>;
  subscribeEvents(
    accessToken: string,
    conversationId: string,
    ctx: BackendRequestContext,
  ): Promise<ReadableStream<Uint8Array>>;

  listTickets(
    accessToken: string,
    params: { status?: string; cursor?: string },
    ctx: BackendRequestContext,
  ): Promise<TicketsListResponse>;
  getTicket(
    accessToken: string,
    trackingId: string,
    ctx: BackendRequestContext,
  ): Promise<TicketDetail>;
  closeTicket(
    accessToken: string,
    trackingId: string,
    ctx: BackendRequestContext,
  ): Promise<TicketDetail>;

  listNotifications?(
    accessToken: string,
    ctx: BackendRequestContext,
  ): Promise<NotificationsListResponse>;
  markNotificationsRead?(
    accessToken: string,
    params: { notificationId?: string; conversationId?: string; all?: boolean },
    ctx: BackendRequestContext,
  ): Promise<NotificationsListResponse>;

  // Optional mock-only Inspector/Cartridge helpers
  getInspectorSnapshot?(
    revealPhone: boolean,
    ctx: BackendRequestContext,
  ): Promise<InspectorSnapshot>;
  setMockCartridge?(cartridgeId: string, ctx: BackendRequestContext): Promise<PortalConfig>;
}
