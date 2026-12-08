import { z } from "zod";

export const CaseReportsSchema = z.object({
  reports: z.array(z.object({
    report_id: z.string().nullable(),
    summary: z.string(),
    kind: z.enum(["original", "merged", "recurrence"]),
    created_at: z.string(),
    closed_at: z.string().nullable(),
    closed_by: z.string().nullable(),
    review_started_at: z.string().nullish(),
    review_started_by: z.string().nullish(),
    resolution_notes: z.string().nullish(),
    details: z.object({
      attachments: z.array(z.object({ type: z.enum(["photo", "audio", "video", "document"]), name: z.string().optional() })).optional(),
      ticket_id: z.string().optional(),
      queue: z.string().optional(),
      description: z.string().optional(),
      citizen_text: z.string().optional(),
      transcript: z.string().optional(),
      media_description: z.string().optional(),
      department: z.string().optional(),
      service: z.string().optional(),
      ward_or_gp: z.string().optional(),
      landmark: z.string().optional(),
      lat: z.number().optional(),
      lon: z.number().optional(),
      urgency: z.string().optional(),
      urgency_score: z.number().optional(),
      sla_hours: z.number().optional(),
      rationale: z.string().optional(),
      channel: z.string().optional(),
    }).nullable(),
  })),
});

export type CaseReport = z.infer<typeof CaseReportsSchema>["reports"][number];
