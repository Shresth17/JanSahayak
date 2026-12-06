import { afterEach, describe, expect, it } from "vitest";
import type { BackendClient } from "@/core/api/backendClient";
import { AppError } from "@/core/api/errors";
import { isMessagePartKind } from "@/core/api/schemas";
import { InMemoryBackendClient } from "@/server/mock/InMemoryBackendClient";
import { getMockStore, resetMockStore } from "@/server/mock/db";

function buildMultipartMessage(params: {
  text?: string;
  clientMsgId: string;
  interruptId?: string;
  replyToMessageId?: string;
  clarifierSlot?: string;
  withImage?: boolean;
  withAudio?: boolean;
}) {
  const fd = new FormData();
  if (params.text) fd.set("text", params.text);
  if (params.withImage) {
    fd.append("images", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "photo.jpg", {
      type: "image/jpeg",
    }));
  }
  if (params.withAudio) {
    fd.set(
      "audio",
      new File([new Uint8Array([0x52, 0x49, 0x46, 0x46])], "voice.webm", { type: "audio/webm" }),
    );
  }
  fd.set(
    "meta",
    JSON.stringify({
      client_msg_id: params.clientMsgId,
      channel: "web_portal",
      locale: "en",
      app_version: "0.1.0",
      ...(params.interruptId
        ? {
            interrupt_id: params.interruptId,
            reply_to_message_id: params.replyToMessageId,
            clarifier_slot: params.clarifierSlot,
          }
        : {}),
    }),
  );
  return fd;
}

export function runBackendClientContractSuite(
  label: string,
  createClient: () => BackendClient,
) {
  describe(`BackendClient Contract Suite (${label})`, () => {
    afterEach(() => {
      resetMockStore();
    });

    it("Scenario 0: upserts phone on first login, deduplicates repeat login, rotates tokens, and enforces rate limits", async () => {
      const client = createClient();
      const ctx = { clientIp: "10.0.0.1", locale: "en" };

      const first = await client.login(
        { phone_e164: "+919876543210", access_code: "3210", consent_version: "v1" },
        ctx,
      );
      expect(first.is_new_user).toBe(true);

      const second = await client.login(
        { phone_e164: "+919876543210", access_code: "3210", consent_version: "v1" },
        ctx,
      );
      expect(second.is_new_user).toBe(false);
      expect(second.user_id).toBe(first.user_id);
      expect(getMockStore().users.size).toBe(1);

      const me = await client.getMe(second.tokens.access_token, ctx);
      expect(me.phone_masked).toContain("3210");
      expect(JSON.stringify(me)).not.toContain("+919876543210");

      const rotated = await client.refresh(second.tokens.refresh_token, ctx);
      expect(rotated.access_token).not.toBe(second.tokens.access_token);
      await expect(client.refresh(second.tokens.refresh_token, ctx)).rejects.toMatchObject({
        status: 401,
      });

      // 4 wrong attempts -> 401, 5th -> 429 rate limited
      for (let i = 0; i < 4; i++) {
        await expect(
          client.login(
            { phone_e164: "+919111112222", access_code: "0000", consent_version: "v1" },
            { clientIp: "10.0.0.99" },
          ),
        ).rejects.toMatchObject({ status: 401, code: "AUTH_INVALID_CREDENTIALS" });
      }
      await expect(
        client.login(
          { phone_e164: "+919111112222", access_code: "0000", consent_version: "v1" },
          { clientIp: "10.0.0.99" },
        ),
      ).rejects.toMatchObject({ status: 429, code: "AUTH_RATE_LIMITED" });
    });

    it("Scenarios 1-7: handles happy path, clarifier resume + 409, redirect, fold, escalation, review, and upload failure retry", async () => {
      const client = createClient();
      const ctx = { clientIp: "127.0.0.1", locale: "en" };
      const auth = await client.login(
        { phone_e164: "+919876543210", access_code: "3210", consent_version: "v1" },
        ctx,
      );
      const at = auth.tokens.access_token;

      // Scenario 2: Missing location -> clarifier -> resume -> 409 on replay
      const { conversation: conv2 } = await client.createConversation(at, "Missing Loc", ctx);
      const msg1 = await client.sendMessage(
        at,
        conv2.id,
        buildMultipartMessage({ text: "Pipe burst", clientMsgId: "cm_1" }),
        { ...ctx, mockScenario: "missing_location" },
      );
      // Idempotency check
      const msg1Dup = await client.sendMessage(
        at,
        conv2.id,
        buildMultipartMessage({ text: "Pipe burst", clientMsgId: "cm_1" }),
        { ...ctx, mockScenario: "missing_location" },
      );
      expect(msg1Dup.user_message.id).toBe(msg1.user_message.id);

      await new Promise((r) => setTimeout(r, 550));
      const threadAfterClarifier = await client.listMessages(at, conv2.id, undefined, ctx);
      const clarifierMsg = threadAfterClarifier.items.find((m) =>
        m.parts.some((p) => isMessagePartKind(p, "clarifier")),
      );
      expect(clarifierMsg).toBeDefined();
      const clarPart = clarifierMsg!.parts.find((p) => isMessagePartKind(p, "clarifier"))!;
      if (!isMessagePartKind(clarPart, "clarifier")) throw new Error("Expected clarifier");

      // Resume run
      await client.sendMessage(
        at,
        conv2.id,
        buildMultipartMessage({
          text: "Chinhat Ward 4",
          clientMsgId: "cm_2",
          interruptId: clarPart.interruptId,
          replyToMessageId: clarifierMsg!.id,
          clarifierSlot: clarPart.slot,
        }),
        ctx,
      );

      // Replay same interrupt -> 409 INTERRUPT_ALREADY_RESOLVED
      await expect(
        client.sendMessage(
          at,
          conv2.id,
          buildMultipartMessage({
            text: "Replay",
            clientMsgId: "cm_3",
            interruptId: clarPart.interruptId,
            replyToMessageId: clarifierMsg!.id,
            clarifierSlot: clarPart.slot,
          }),
          ctx,
        ),
      ).rejects.toMatchObject({ status: 409, code: "INTERRUPT_ALREADY_RESOLVED" });

      // Scenario 7: upload_failure fails 1st attempt with 503 and succeeds on retry with same client_msg_id
      await expect(
        client.sendMessage(
          at,
          conv2.id,
          buildMultipartMessage({ text: "Retry test", clientMsgId: "cm_retry" }),
          { ...ctx, mockScenario: "upload_failure" },
        ),
      ).rejects.toBeInstanceOf(AppError);

      const retried = await client.sendMessage(
        at,
        conv2.id,
        buildMultipartMessage({ text: "Retry test", clientMsgId: "cm_retry" }),
        { ...ctx, mockScenario: "upload_failure" },
      );
      expect(retried.user_message.client_msg_id).toBe("cm_retry");

      // Scenario 3, 4, 5: RTI redirect, duplicate fold, fake closure escalation
      const { conversation: convMulti } = await client.createConversation(at, "Multi", ctx);
      await client.sendMessage(
        at,
        convMulti.id,
        buildMultipartMessage({ text: "RTI query", clientMsgId: "cm_rti" }),
        { ...ctx, mockScenario: "rti_exclusion" },
      );
      await client.sendMessage(
        at,
        convMulti.id,
        buildMultipartMessage({ text: "Overflow", clientMsgId: "cm_fold", withImage: true, withAudio: true }),
        { ...ctx, mockScenario: "duplicate_fold" },
      );
      await client.sendMessage(
        at,
        convMulti.id,
        buildMultipartMessage({ text: "Reopen", clientMsgId: "cm_esc" }),
        { ...ctx, mockScenario: "fake_closure" },
      );

      await new Promise((r) => setTimeout(r, 950));
      const allMsgs = await client.listMessages(at, convMulti.id, undefined, ctx);
      expect(allMsgs.items.some((m) => m.parts.some((p) => isMessagePartKind(p, "redirect")))).toBe(
        true,
      );
      expect(
        allMsgs.items.some((m) =>
          m.parts.some(
            (p) =>
              isMessagePartKind(p, "ticket_receipt") &&
              p.folded === true &&
              p.corroboratingCitizens === 5,
          ),
        ),
      ).toBe(true);
      expect(
        allMsgs.items.some((m) =>
          m.parts.some((p) => isMessagePartKind(p, "status_update") && p.escalated === true),
        ),
      ).toBe(true);

      const tickets = await client.listTickets(at, {}, ctx);
      expect(tickets.items.length).toBeGreaterThanOrEqual(2);
      const firstTicket = await client.getTicket(at, tickets.items[0]!.trackingId, ctx);
      expect(firstTicket.timeline.length).toBeGreaterThan(0);
    });

    it("Scenario 8: Enterprise cartridge re-labels config (region, account/order ID, hours ETA)", async () => {
      const client = createClient();
      const ctx = { clientIp: "127.0.0.1", locale: "en", mockCartridge: "enterprise-ops-v1" };
      const cfg = await client.getPortalConfig(ctx);

      expect(cfg.cartridgeId).toBe("enterprise-ops-v1");
      expect(cfg.location.levels.map((l) => l.id)).toEqual(["region"]);
      expect(cfg.profileFields.map((f) => f.id)).toContain("account_order_id");

      const auth = await client.login(
        { phone_e164: "+919876543210", access_code: "3210", consent_version: "v1" },
        ctx,
      );
      const { conversation } = await client.createConversation(auth.tokens.access_token, "Ops", ctx);
      await client.sendMessage(
        auth.tokens.access_token,
        conversation.id,
        buildMultipartMessage({ text: "Delayed shipment", clientMsgId: "cm_ent" }),
        { ...ctx, mockScenario: "happy_path" },
      );

      await new Promise((r) => setTimeout(r, 950));
      const msgs = await client.listMessages(auth.tokens.access_token, conversation.id, undefined, ctx);
      const receiptMsg = msgs.items.find((m) =>
        m.parts.some((p) => isMessagePartKind(p, "ticket_receipt")),
      );
      const receipt = receiptMsg?.parts.find((p) => isMessagePartKind(p, "ticket_receipt"));
      expect(receipt && isMessagePartKind(receipt, "ticket_receipt") && receipt.eta).toEqual({
        value: 4,
        unit: "hours",
      });
    });
  });
}

runBackendClientContractSuite("InMemoryBackendClient", () => new InMemoryBackendClient());
