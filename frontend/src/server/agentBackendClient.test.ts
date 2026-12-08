// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMessagePartKind, type SseEvent } from "@/core/api/schemas";
import { AppError } from "@/core/api/errors";
import { AgentBackendClient } from "./agentBackendClient";
import { getMockStore, resetMockStore } from "./mock/db";

const BASE_URL = "https://agent.example.test";
const ctx = { clientIp: "127.0.0.1", locale: "en" };

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AgentBackendClient", () => {
  beforeEach(() => {
    resetMockStore();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("delivers the Hindi redirect with its official destination and finishes without a ticket", async () => {
    const card = { category: "rti_up", en: "Use UP RTI Online", hi: "यूपी आरटीआई पोर्टल खोलें", url: "https://rtionline.up.gov.in/" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({
      thread_id: "THR-RTI", status: "REDIRECTED", redirect_card: card,
    })));
    const client = new AgentBackendClient(BASE_URL);
    const { tokens } = await client.login({ phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" }, ctx);
    const { conversation } = await client.createConversation(tokens.access_token, "RTI", ctx);
    const data = new FormData();
    data.set("text", "आरटीआई से सूचना चाहिए");
    data.set("meta", JSON.stringify({ client_msg_id: "rti-test", channel: "web_portal", locale: "hi", app_version: "1.0" }));
    await client.sendMessage(tokens.access_token, conversation.id, data, ctx);
    await client.flushPendingRuns(conversation.id);
    const history = await client.listMessages(tokens.access_token, conversation.id, undefined, ctx);
    const parts = history.items.flatMap(message => message.parts);
    expect(parts.find(part => part.kind === "redirect")).toMatchObject({ body_i18n: { hi: card.hi }, cta: { href: card.url } });
    expect(parts.some(part => part.kind === "ticket_receipt")).toBe(false);
  });

  it("adds 112 advice for an audio transcript even while the agent asks for location", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({
      thread_id: "THR-EMERGENCY", status: "INTERRUPTED_ACTIVE_CLARIFICATION",
      conversation_history: [{ role: "citizen", text: "यहाँ लोग मारपीट कर रहे हैं" }],
      pending_interrupt: { interrupt_type: "ACTIVE_CLARIFICATION", prompt: "Where?", missing_slots: ["location"] },
    })));
    const client = new AgentBackendClient(BASE_URL);
    const login = await client.login({ phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" }, ctx);
    const token = login.tokens.access_token;
    const { conversation } = await client.createConversation(token, "Test", ctx);
    const data = new FormData();
    data.set("audio", new File([new Uint8Array([4, 5, 6])], "voice.webm", { type: "audio/webm" }));
    data.set("meta", JSON.stringify({ client_msg_id: "emergency-audio", channel: "web_portal", locale: "hi", app_version: "1.0" }));
    await client.sendMessage(token, conversation.id, data, ctx);
    await client.flushPendingRuns(conversation.id);
    const history = await client.listMessages(token, conversation.id, undefined, ctx);
    expect(history.items.some((message) => message.parts.some((part) => isMessagePartKind(part, "text") && part.safety_notice === "emergency_112"))).toBe(true);
    expect(history.items.some((message) => message.parts.some((part) => part.kind === "clarifier"))).toBe(true);
  });

  it("closes an owned shared case on the backend and syncs both citizens", async () => {
    const client = new AgentBackendClient(BASE_URL);
    const first = await client.login({ phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" }, ctx);
    const second = await client.login({ phone_e164: "+919876543211", access_code: "3211", consent_version: "1.0" }, ctx);
    const outsider = await client.login({ phone_e164: "+919876543212", access_code: "3212", consent_version: "1.0" }, ctx);
    const firstId = (await client.getMe(first.tokens.access_token, ctx)).user_id;
    const secondId = (await client.getMe(second.tokens.access_token, ctx)).user_id;
    const detail = {
      trackingId: "JS-SHARED", masterIncidentId: "JS-SHARED", status: "routed", createdAt: "2026-01-01T00:00:00Z",
      primaryDepartment: { id: "water", label: "Water" }, secondaryDepartments: [], timeline: [],
    };
    const store = getMockStore();
    store.tickets.set("JS-SHARED", { ownerUserId: firstId, detail: { ...detail } });
    store.tickets.set(`${secondId}:JS-SHARED`, { ownerUserId: secondId, detail: { ...detail } });
    let status = "OPEN";
    let linkedReportOpen = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith("/resolution-feedback")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ decision: "SATISFIED", citizen_id: secondId });
        if (linkedReportOpen) return Response.json({ detail: "LINKED_REPORTS_OPEN" }, { status: 409 });
        status = "CLOSED";
        return jsonResponse({ case: { case_id: "JS-SHARED", status, metadata: { citizen_verification: { status: "SATISFIED" } } } });
      }
      return jsonResponse({ case_id: "JS-SHARED", status, metadata: { citizen_verification: { status: status === "CLOSED" ? "SATISFIED" : "PENDING" } } });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(client.closeTicket(outsider.tokens.access_token, "JS-SHARED", ctx)).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(client.closeTicket(second.tokens.access_token, "JS-SHARED", ctx)).rejects.toMatchObject({
      status: 409, messageKey: "complaints.linkedReportsOpen",
    });
    expect(store.tickets.get("JS-SHARED")?.detail.status).not.toBe("closed");
    linkedReportOpen = false;
    const closed = await client.closeTicket(second.tokens.access_token, "JS-SHARED", ctx);
    expect(closed.status).toBe("closed");
    expect(store.tickets.get("JS-SHARED")?.detail.status).toBe("closed");
    expect(store.tickets.get(`${secondId}:JS-SHARED`)?.detail.status).toBe("closed");
  });

  it("maps multimodal upload to /upload, renders clarifier, resumes /clarify, and syncs live ticket", async () => {
    const capturedRequests: Array<{ url: string; method: string; body: unknown }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      capturedRequests.push({ url, method, body: init?.body });

      if (url === `${BASE_URL}/api/v1/citizen/grievances/upload`) {
        const fd = init?.body as FormData;
        expect(fd.get("channel")).toBe("user_portal");
        expect(fd.get("text")).toBe("Transformer sparking since morning");
        expect(fd.get("ward_or_gp")).toBe("Chinhat, Lucknow");
        expect(fd.get("lat")).toBe("26.8467");
        expect(fd.get("lon")).toBe("80.9462");
        expect(fd.get("citizen_id")).not.toContain("9876543210");
        expect(fd.get("audio_file")).toBeInstanceOf(Blob);
        expect(fd.getAll("media_files")).toHaveLength(1);

        return jsonResponse({
          thread_id: "THR-123456",
          status: "INTERRUPTED_ACTIVE_CLARIFICATION",
          pending_interrupt: {
            interrupt_type: "active_clarification",
            thread_id: "THR-123456",
            prompt: "Please specify the exact pole number or landmark.",
            missing_slots: ["location"],
            unresolved_conflicts: [],
          },
          audit_log: [
            { node: "privacy_router", turn: 1 },
            { node: "cross_modal_fusion", turn: 1 },
            { node: "active_clarification", turn: 1 },
          ],
        });
      }

      if (url === `${BASE_URL}/api/v1/citizen/grievances/THR-123456/clarify`) {
        const parsedBody = JSON.parse(String(init?.body)) as {
          reply: {
            text?: string;
            ward_or_gp?: string;
            location?: { lat: number; lon: number; source: string };
          };
        };
        expect(parsedBody.reply.text).toBe("Near Chinhat Crossing");
        expect(parsedBody.reply.ward_or_gp).toBe("Near Chinhat Crossing");
        expect(parsedBody.reply.location).toMatchObject({
          lat: 26.88,
          lon: 81.05,
          source: "device_gps",
        });

        return jsonResponse({
          thread_id: "THR-123456",
          status: "TICKETED",
          pending_interrupt: null,
          master_case_id: "JS-9947329DE1",
          case_action: "FOLDED_ACTIVE",
          is_p0_emergency: true,
          escalation_level: 2,
          unique_reporter_count: 3,
          triage_output: {
            service: "Broken Transformer",
            department: "Electricity / UPPCL",
            urgency: "P0",
            sla_hours: 12,
            confidence: 0.94,
            jurisdiction_clear: true,
            issue_summary: "Sparking transformer near Chinhat Crossing",
          },
          routing_decision: {
            queue_name: "UPPCL_LKO_P0",
            department: "Electricity / UPPCL",
            service: "Broken Transformer",
            sla_hours: 12,
            is_p0_emergency: true,
            escalation_level: 2,
            policy_tags: ["SAFETY_P0"],
            master_case_id: "JS-9947329DE1",
          },
          dispatch_result: {
            dispatch_id: "DSP-1",
            ticket_id: "JS-9947329DE1",
            master_case_id: "JS-9947329DE1",
            queue_name: "UPPCL_LKO_P0",
            is_p0_emergency: true,
            escalation_level: 2,
            citizen_message: "Emergency electricity ticket JS-9947329DE1 logged.",
            emergency_112_warning: "Call 112 if wires are live on ground.",
            unique_reporter_count: 3,
          },
          audit_log: [
            { node: "active_clarification", turn: 2 },
            { node: "semantic_triage", turn: 2 },
            { node: "geo_semantic_radar", turn: 2 },
            { node: "dispatch_analytics", turn: 2 },
          ],
        });
      }

      if (url === `${BASE_URL}/api/v1/official/cases/JS-9947329DE1`) {
        return jsonResponse({
          case_id: "JS-9947329DE1",
          department: "Electricity / UPPCL",
          service: "Broken Transformer",
          issue_summary: "Sparking transformer near Chinhat Crossing",
          sla_hours: 12,
          status: "IN_PROGRESS",
          escalation_level: 3,
          unique_reporter_count: 4,
          assigned_queue: "UPPCL_LKO_SENIOR",
          updated_at: "2026-12-07T10:00:00Z",
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new AgentBackendClient(BASE_URL);
    const loginRes = await client.login(
      { phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" },
      ctx,
    );
    const at = loginRes.tokens.access_token;

    await client.updateMe(
      at,
      { default_location: { district: "lucknow", block: "lko-chinhat" } },
      ctx,
    );

    const { conversation } = await client.createConversation(at, "Test", ctx);

    const sseStream = await client.subscribeEvents(at, conversation.id, {
      ...ctx,
      includeTraces: true,
    });
    const sseReader = sseStream.getReader();
    const collectedSse: SseEvent[] = [];
    const decoder = new TextDecoder();
    const readLoop = (async () => {
      while (true) {
        const { value, done } = await sseReader.read();
        if (done) break;
        const textChunk = decoder.decode(value, { stream: true });
        for (const block of textChunk.split("\n\n")) {
          const dataLine = block
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (dataLine) {
            collectedSse.push(JSON.parse(dataLine.slice(6)) as SseEvent);
          }
        }
      }
    })();

    const fd1 = new FormData();
    fd1.set("text", "Transformer sparking since morning");
    fd1.append("images", new File([new Uint8Array([1, 2, 3])], "pole.jpg", { type: "image/jpeg" }));
    fd1.set("audio", new File([new Uint8Array([4, 5, 6])], "voice.webm", { type: "audio/webm" }));
    fd1.set(
      "meta",
      JSON.stringify({
        client_msg_id: "cmsg_1",
        channel: "web_portal",
        locale: "en",
        voice_locale: "hi",
        app_version: "1.0.0",
        exif_gps: { lat: 26.8467, lng: 80.9462 },
      }),
    );

    const send1 = await client.sendMessage(at, conversation.id, fd1, ctx);
    expect(send1.user_message.parts.some((p) => p.kind === "image")).toBe(true);
    expect(send1.user_message.parts.some((p) => p.kind === "audio")).toBe(true);

    await client.flushPendingRuns(conversation.id);

    const histAfterClarifier = await client.listMessages(at, conversation.id, undefined, ctx);
    const clarifierMsg = histAfterClarifier.items.find((m) =>
      m.parts.some((p) => p.kind === "clarifier"),
    );
    expect(clarifierMsg).toBeDefined();
    const clarifierPart = clarifierMsg?.parts.find((p) => isMessagePartKind(p, "clarifier"));
    if (!clarifierPart || !isMessagePartKind(clarifierPart, "clarifier")) throw new Error("Missing clarifier");
    expect(clarifierPart).toMatchObject({
      kind: "clarifier",
      interruptId: expect.stringMatching(/^THR-123456:/),
      slot: "location",
      answered: false,
    });

    const fd2 = new FormData();
    fd2.set("text", "Near Chinhat Crossing");
    fd2.set(
      "meta",
      JSON.stringify({
        client_msg_id: "cmsg_2",
        channel: "web_portal",
        locale: "en",
        app_version: "1.0.0",
        interrupt_id: clarifierPart?.interruptId,
        clarifier_slot: "location",
        device_geo: { lat: 26.88, lng: 81.05 },
      }),
    );

    await client.sendMessage(at, conversation.id, fd2, ctx);

    await expect(
      client.sendMessage(at, conversation.id, fd2, ctx),
    ).rejects.toThrowError(AppError);

    await client.flushPendingRuns(conversation.id);

    const histFinal = await client.listMessages(at, conversation.id, undefined, ctx);
    const ticketMsg = histFinal.items.find((m) =>
      m.parts.some((p) => p.kind === "ticket_receipt"),
    );
    expect(ticketMsg).toBeDefined();

    const textPart = ticketMsg?.parts.find((p) => p.kind === "text");
    expect(textPart).toMatchObject({
      kind: "text",
      text_i18n: {
        en: expect.stringContaining("112"),
        hi: expect.stringContaining("112"),
      },
    });

    const receiptPart = ticketMsg?.parts.find((p) => p.kind === "ticket_receipt");
    expect(receiptPart).toMatchObject({
      kind: "ticket_receipt",
      trackingId: "JS-9947329DE1",
      eta: { value: 12, unit: "hours" },
      corroboratingCitizens: 2,
      folded: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    const traces = collectedSse.filter((e) => e.type === "trace");
    expect(traces.length).toBeGreaterThanOrEqual(4);

    const liveTicket = await client.getTicket(at, "JS-9947329DE1", ctx);
    expect(liveTicket.corroboratingCitizens).toBe(3);
    expect(liveTicket.escalation?.currentIndex).toBe(2);
    expect(liveTicket.primaryDepartment.label_i18n?.hi).toContain("विद्युत");

    const ticketsList = await client.listTickets(at, {}, ctx);
    expect(ticketsList.items).toHaveLength(1);

    await sseReader.cancel();
    await readLoop;
    expect(capturedRequests).toHaveLength(4);
  });

  it("emits a retryable error message when the upstream agent fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service unavailable", { status: 503 })),
    );

    const client = new AgentBackendClient(BASE_URL);
    const loginRes = await client.login(
      { phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" },
      ctx,
    );
    const at = loginRes.tokens.access_token;
    const { conversation } = await client.createConversation(at, undefined, ctx);

    const fd = new FormData();
    fd.set("text", "Road broken near market");
    fd.set(
      "meta",
      JSON.stringify({
        client_msg_id: "cmsg_err",
        channel: "web_portal",
        locale: "hi",
        app_version: "1.0.0",
      }),
    );

    await client.sendMessage(at, conversation.id, fd, ctx);
    await client.flushPendingRuns(conversation.id);

    const history = await client.listMessages(at, conversation.id, undefined, ctx);
    const errorMsg = history.items.find((m) => m.parts.some((p) => p.kind === "error"));
    expect(errorMsg).toBeDefined();
    expect(errorMsg?.parts[0]).toMatchObject({
      kind: "error",
      code: "UPSTREAM_ERROR",
      retryable: true,
    });
  });

  it("handles boolean emergency_112_warning=false without appending a 112 emergency warning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          thread_id: "THR-NONP0",
          status: "TICKETED",
          pending_interrupt: null,
          master_case_id: "JS-NONP0123",
          case_action: "NEW_CASE",
          is_p0_emergency: false,
          escalation_level: 0,
          unique_reporter_count: 1,
          triage_output: {
            service: "streetlight_repair",
            department: "Electricity & Streetlighting",
            sla_hours: 48,
          },
          dispatch_result: {
            ticket_id: "TKT-NONP0",
            master_case_id: "JS-NONP0123",
            citizen_message: "Grievance TKT-NONP0 registered as Master Case JS-NONP0123.",
            emergency_112_warning: false,
          },
        }),
      ),
    );

    const client = new AgentBackendClient(BASE_URL);
    const loginRes = await client.login(
      { phone_e164: "+919876543210", access_code: "3210", consent_version: "1.0" },
      ctx,
    );
    const at = loginRes.tokens.access_token;
    const { conversation } = await client.createConversation(at, undefined, ctx);

    const fd = new FormData();
    fd.set("text", "Street light out in Chinhat");
    fd.set(
      "meta",
      JSON.stringify({
        client_msg_id: "cmsg_nonp0",
        channel: "web_portal",
        locale: "en",
        app_version: "1.0.0",
      }),
    );

    await client.sendMessage(at, conversation.id, fd, ctx);
    await client.flushPendingRuns(conversation.id);

    const history = await client.listMessages(at, conversation.id, undefined, ctx);
    const receiptMsg = history.items.find((m) =>
      m.parts.some((p) => p.kind === "ticket_receipt"),
    );
    expect(receiptMsg).toBeDefined();
    const textPart = receiptMsg?.parts.find((p) => p.kind === "text");
    expect(textPart).toBeDefined();
    expect(textPart && isMessagePartKind(textPart, "text")).toBe(true);
    if (textPart && isMessagePartKind(textPart, "text")) {
      expect(textPart.text).not.toContain("112");
      expect(textPart.text_i18n?.hi).not.toContain("112");
    }
    const receiptPart = receiptMsg?.parts.find((p) => p.kind === "ticket_receipt");
    expect(receiptPart && isMessagePartKind(receiptPart, "ticket_receipt")).toBe(true);
    if (receiptPart && isMessagePartKind(receiptPart, "ticket_receipt")) {
      expect(receiptPart.secondaryDepartments[0]?.label).toBe("Streetlight Repair");
    }
  });
});
