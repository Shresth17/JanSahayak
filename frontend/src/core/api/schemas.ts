import { z } from "zod";

export const LocalizedTextSchema = z.union([z.string(), z.record(z.string(), z.string())]);
export type LocalizedText = z.infer<typeof LocalizedTextSchema>;

export const EtaSchema = z.object({
  value: z.number().nonnegative(),
  unit: z.enum(["hours", "days"]),
});
export type Eta = z.infer<typeof EtaSchema>;

export const DeptSchema = z.object({
  id: z.string(),
  label: z.string(),
  label_i18n: z.record(z.string(), z.string()).optional(),
});
export type Dept = z.infer<typeof DeptSchema>;

export const EscalationStepSchema = z.object({
  id: z.string(),
  label: z.string(),
  label_i18n: z.record(z.string(), z.string()).optional(),
  due: EtaSchema.optional(),
  state: z.enum(["done", "current", "upcoming"]),
});
export type EscalationStep = z.infer<typeof EscalationStepSchema>;

export const EscalationSchema = z.object({
  currentIndex: z.number().int().nonnegative(),
  steps: z.array(EscalationStepSchema),
});
export type Escalation = z.infer<typeof EscalationSchema>;

export const LocationLevelSchema = z.object({
  id: z.string(),
  label: LocalizedTextSchema.optional(),
  labelKey: z.string().optional(),
  source: z.enum(["api", "text"]),
  required: z.boolean().optional(),
  parentLevelId: z.string().optional(),
});
export type LocationLevel = z.infer<typeof LocationLevelSchema>;

export const ProfileFieldSchema = z.object({
  id: z.string(),
  label: LocalizedTextSchema.optional(),
  labelKey: z.string().optional(),
  kind: z.literal("text"),
  optional: z.boolean().default(true),
  pattern: z.string().optional(),
  placeholder: LocalizedTextSchema.optional(),
});
export type ProfileField = z.infer<typeof ProfileFieldSchema>;

export const QuickActionSchema = z.object({
  id: z.string(),
  label: LocalizedTextSchema,
  prompt: LocalizedTextSchema,
  icon: z.string().optional(),
});
export type QuickAction = z.infer<typeof QuickActionSchema>;

export const PortalConfigSchema = z.object({
  portalName: LocalizedTextSchema,
  logo: z.string().optional(),
  welcomeTitle: z.record(z.string(), z.string()),
  welcomeBody: z.record(z.string(), z.string()),
  quickActions: z.array(QuickActionSchema),
  supportedLanguages: z.array(z.string()),
  uploadLimits: z.object({
    imageMB: z.number().positive(),
    audioSeconds: z.number().positive(),
    maxImages: z.number().int().positive(),
  }),
  showEta: z.boolean(),
  disclaimer: LocalizedTextSchema,
  cartridgeId: z.string(),
  auth: z.object({
    method: z.enum(["phone_last4", "phone_otp"]),
    demoBanner: z.boolean(),
    consentVersion: z.string(),
  }),
  features: z.object({
    voiceReplies: z.boolean(),
    onboardingProfile: z.boolean(),
    browserTts: z.boolean(),
    pwaInstallPrompt: z.boolean(),
  }),
  location: z.object({
    levels: z.array(LocationLevelSchema),
  }),
  profileFields: z.array(ProfileFieldSchema),
});
export type PortalConfig = z.infer<typeof PortalConfigSchema>;

export const GeoOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
});
export type GeoOption = z.infer<typeof GeoOptionSchema>;

export const LoginRequestSchema = z.object({
  phone_e164: z.string().regex(/^\+91[6-9]\d{9}$/),
  access_code: z.string().regex(/^\d{4,6}$/),
  consent_version: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const LoginResponseSchema = z.object({
  user_id: z.string(),
  is_new_user: z.boolean(),
});
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const NotificationPrefsSchema = z.object({
  whatsapp: z.boolean(),
  sms: z.boolean(),
  in_app: z.boolean(),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

export const MeResponseSchema = z.object({
  user_id: z.string(),
  phone_masked: z.string(),
  display_name: z.string().optional(),
  preferred_locale: z.string(),
  preferred_voice_locale: z.string().optional(),
  default_location: z.record(z.string(), z.string()),
  profile_extra: z.record(z.string(), z.string()),
  consent_version: z.string().optional(),
  consent_at: z.string().optional(),
  notification_prefs: NotificationPrefsSchema.optional(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const MePatchSchema = z.object({
  display_name: z.string().max(120).optional(),
  preferred_locale: z.string().min(2).max(10).optional(),
  preferred_voice_locale: z.string().min(2).max(10).optional(),
  default_location: z.record(z.string(), z.string()).optional(),
  profile_extra: z.record(z.string(), z.string()).optional(),
  notification_prefs: NotificationPrefsSchema.optional(),
});
export type MePatch = z.infer<typeof MePatchSchema>;

export const PipelineStepSchema = z.object({
  id: z.string(),
  labelKey: z.string(),
  state: z.enum(["pending", "active", "done", "skipped"]),
});
export type PipelineStep = z.infer<typeof PipelineStepSchema>;

export const DecisionEvidenceSchema = z.object({
  modalities: z.array(z.string()), pii_masked: z.number(), identity_hashed: z.boolean(),
  conflicts_checked: z.number(), human_verified: z.boolean(),
  severity: z.record(z.string(), z.object({ quote: z.string(), points: z.number() })).optional(),
});

export const KnownMessagePartSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    text_i18n: z.record(z.string(), z.string()).optional(),
    safety_notice: z.literal("emergency_112").optional(),
    lang: z.string().optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("image"),
    url: z.string(),
    width: z.number().optional(),
    height: z.number().optional(),
  }),
  z.object({
    kind: z.literal("document"),
    url: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
    sizeBytes: z.number().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("audio"),
    url: z.string(),
    durationMs: z.number().nonnegative(),
    transcript: z.string().optional(),
  }),
  z.object({
    kind: z.literal("pipeline_progress"),
    steps: z.array(PipelineStepSchema),
  }),
  z.object({
    kind: z.literal("clarifier"),
    interruptId: z.string(),
    slot: z.string(),
    question: z.string(),
    question_i18n: z.record(z.string(), z.string()).optional(),
    notedPoints: z.array(z.string()).optional(),
    requestedBy: z.enum(["agent", "official", "resolution"]).optional(),
    caseId: z.string().optional(),
    quickReplies: z.array(z.string()).optional(),
    quickReplies_i18n: z.record(z.string(), z.array(z.string())).optional(),
    answered: z.boolean().optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("ticket_receipt"),
    decision: DecisionEvidenceSchema.optional(),
    trackingId: z.string(),
    masterIncidentId: z.string().optional(),
    primaryDepartment: DeptSchema,
    secondaryDepartments: z.array(DeptSchema),
    eta: EtaSchema.optional(),
    status: z.string(),
    corroboratingCitizens: z.number().int().nonnegative().optional(),
    folded: z.boolean().optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("redirect"),
    code: z.string(),
    title: z.string(),
    title_i18n: z.record(z.string(), z.string()).optional(),
    body: z.string(),
    body_i18n: z.record(z.string(), z.string()).optional(),
    cta: z
      .object({
        label: z.string(),
        label_i18n: z.record(z.string(), z.string()).optional(),
        href: z.string(),
      })
      .optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("status_update"),
    trackingId: z.string(),
    from: z.string(),
    to: z.string(),
    note: z.string().optional(),
    note_i18n: z.record(z.string(), z.string()).optional(),
    escalated: z.boolean().optional(),
    escalation: EscalationSchema.optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("review_pending"),
    note: z.string().optional(),
    note_i18n: z.record(z.string(), z.string()).optional(),
    audioUrl: z.string().optional(),
  }),
  z.object({
    kind: z.literal("error"),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }),
]);

export const UnknownMessagePartSchema = z
  .object({
    kind: z.string().min(1),
  })
  .passthrough();

const KNOWN_MESSAGE_KINDS = new Set([
  "text",
  "image",
  "document",
  "audio",
  "pipeline_progress",
  "clarifier",
  "ticket_receipt",
  "redirect",
  "status_update",
  "review_pending",
  "error",
]);

export const MessagePartSchema = z.union([
  KnownMessagePartSchema,
  UnknownMessagePartSchema.refine((part) => !KNOWN_MESSAGE_KINDS.has(part.kind), {
    message: "Invalid known message part payload",
  }),
]);
export type KnownMessagePart = z.infer<typeof KnownMessagePartSchema>;
export type MessagePart = z.infer<typeof MessagePartSchema>;

export function isMessagePartKind<K extends KnownMessagePart["kind"]>(
  part: MessagePart,
  kind: K,
): part is Extract<KnownMessagePart, { kind: K }> {
  return part.kind === kind && KNOWN_MESSAGE_KINDS.has(kind);
}

export const MessageDeliveryStatusSchema = z.enum([
  "queued",
  "uploading",
  "sent",
  "processing",
  "delivered",
  "failed",
]);
export type MessageDeliveryStatus = z.infer<typeof MessageDeliveryStatusSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  conversation_id: z.string(),
  role: z.enum(["citizen", "agent", "system"]),
  client_msg_id: z.string().optional(),
  created_at: z.string(),
  status: MessageDeliveryStatusSchema.optional(),
  parts: z.array(MessagePartSchema),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ConversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  title_i18n: z.record(z.string(), z.string()).optional(),
  created_at: z.string(),
  updated_at: z.string(),
  last_message_preview: z.string().optional(),
  pending_interrupt_id: z.string().optional(),
  cartridge_id: z.string().optional(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const ConversationsListResponseSchema = z.object({
  items: z.array(ConversationSummarySchema),
  next_cursor: z.string().optional(),
});
export type ConversationsListResponse = z.infer<typeof ConversationsListResponseSchema>;

export const MessagesListResponseSchema = z.object({
  items: z.array(ChatMessageSchema),
  next_cursor: z.string().optional(),
});
export type MessagesListResponse = z.infer<typeof MessagesListResponseSchema>;

export const GeoPointSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  accuracy_m: z.number().optional(),
  captured_at: z.string().optional(),
});
export type GeoPoint = z.infer<typeof GeoPointSchema>;

export const SendMessageMetaSchema = z.object({
  client_msg_id: z.string().min(1),
  channel: z.literal("web_portal"),
  locale: z.string().min(2),
  voice_locale: z.string().min(2).optional(),
  app_version: z.string().min(1),
  exif_gps: GeoPointSchema.optional(),
  device_geo: GeoPointSchema.optional(),
  reply_to_message_id: z.string().optional(),
  interrupt_id: z.string().optional(),
  clarifier_slot: z.string().optional(),
});
export type SendMessageMeta = z.infer<typeof SendMessageMetaSchema>;

export const SendMessageResponseSchema = z.object({
  user_message: ChatMessageSchema,
  run_id: z.string().optional(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

export const TraceStageSchema = z.object({
  stage: z.enum(["privacy", "fusion", "slot_check", "triage", "radar", "dispatch"]),
  status: z.enum(["started", "completed", "interrupted", "skipped"]),
  duration_ms: z.number().nonnegative(),
  detail: z.record(z.string(), z.unknown()),
});
export type TraceStage = z.infer<typeof TraceStageSchema>;

export const SseEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    id: z.string(),
    message: ChatMessageSchema,
  }),
  z.object({
    type: z.literal("pipeline_step"),
    id: z.string(),
    message_id: z.string(),
    steps: z.array(PipelineStepSchema),
  }),
  z.object({
    type: z.literal("status_update"),
    id: z.string(),
    message: ChatMessageSchema,
  }),
  z.object({
    type: z.literal("error"),
    id: z.string(),
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
  }),
  z.object({
    type: z.literal("trace"),
    id: z.string(),
    run_id: z.string(),
    trace: TraceStageSchema,
  }),
]);
export type SseEvent = z.infer<typeof SseEventSchema>;

export const TicketSummarySchema = z.object({
  trackingId: z.string(),
  masterIncidentId: z.string().optional(),
  status: z.string(),
  createdAt: z.string(),
  primaryDepartment: DeptSchema,
  secondaryDepartments: z.array(DeptSchema),
  eta: EtaSchema.optional(),
  corroboratingCitizens: z.number().int().nonnegative().optional(),
  reopened: z.boolean().optional(),
  cartridgeId: z.string().optional(),
});
export type TicketSummary = z.infer<typeof TicketSummarySchema>;

export const TimelineEntrySchema = z.object({
  at: z.string(),
  status: z.string(),
  note: z.string().optional(),
});
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const TicketDetailSchema = TicketSummarySchema.extend({
  escalation: EscalationSchema.optional(),
  timeline: z.array(TimelineEntrySchema),
  conversationId: z.string().optional(),
  summary: z.string().optional(),
  verificationState: z
    .enum(["pending", "verifying", "satisfied", "reopened", "escalated_dm", "dm_closed"])
    .optional(),
  reopenLocked: z.boolean().optional(),
  reopenCount: z.number().int().nonnegative().optional(),
  resolutionReport: z
    .object({
      en: z.string().optional(),
      hi: z.string().optional(),
      generatedAt: z.string().optional(),
    })
    .optional(),
});
export type TicketDetail = z.infer<typeof TicketDetailSchema>;

export const TicketsListResponseSchema = z.object({
  items: z.array(TicketSummarySchema),
  next_cursor: z.string().optional(),
});
export type TicketsListResponse = z.infer<typeof TicketsListResponseSchema>;

export const InspectorUserRowSchema = z.object({
  id: z.string(),
  phone_masked: z.string(),
  phone_e164: z.string().optional(),
  display_name: z.string().optional(),
  preferred_locale: z.string(),
  default_location: z.record(z.string(), z.string()),
  profile_extra: z.record(z.string(), z.string()),
  consent_version: z.string().optional(),
  consent_at: z.string().optional(),
  created_at: z.string(),
  last_login_at: z.string().optional(),
});
export type InspectorUserRow = z.infer<typeof InspectorUserRowSchema>;

export const InspectorSnapshotSchema = z.object({
  activeCartridgeId: z.string(),
  availableCartridges: z.array(z.object({ id: z.string(), label: z.string() })),
  users: z.array(InspectorUserRowSchema),
});
export type InspectorSnapshot = z.infer<typeof InspectorSnapshotSchema>;

export const PortalNotificationSchema = z.object({
  id: z.string(),
  conversation_id: z.string(),
  tracking_id: z.string(),
  request_id: z.string(),
  requested_by: z.enum(["official", "agent", "resolution"]),
  title: z.string(),
  title_i18n: z.record(z.string(), z.string()).optional(),
  message: z.string(),
  message_i18n: z.record(z.string(), z.string()).optional(),
  read: z.boolean(),
  created_at: z.string(),
});
export type PortalNotification = z.infer<typeof PortalNotificationSchema>;

export const NotificationsListResponseSchema = z.object({
  items: z.array(PortalNotificationSchema),
  unread_count: z.number().int().nonnegative(),
});
export type NotificationsListResponse = z.infer<typeof NotificationsListResponseSchema>;
