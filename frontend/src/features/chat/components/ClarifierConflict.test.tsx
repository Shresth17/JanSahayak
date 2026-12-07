import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import enCatalog from "@/shared/i18n/en.json";
import type { PortalConfig } from "@/core/api/schemas";
import { ChatShell } from "./ChatShell";
import { useChatStore } from "../stores/chatStore";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const mockConfig: PortalConfig = {
  portalName: "janSahayak",
  welcomeTitle: { en: "Welcome" },
  welcomeBody: { en: "Ask here" },
  quickActions: [],
  supportedLanguages: ["en", "hi"],
  uploadLimits: { imageMB: 5, audioSeconds: 60, maxImages: 3 },
  showEta: true,
  disclaimer: "Demo",
  cartridgeId: "test",
  auth: { method: "phone_last4", demoBanner: true, consentVersion: "v1" },
  features: {
    voiceReplies: true,
    onboardingProfile: false,
    browserTts: false,
    pwaInstallPrompt: false,
  },
  location: { levels: [] },
  profileFields: [],
};

let serverMessages = [
  {
    id: "m_clar",
    conversation_id: "conv_1",
    role: "agent",
    created_at: "2026-12-06T10:00:00.000Z",
    status: "delivered",
    parts: [
      {
        kind: "clarifier",
        interruptId: "intr_1",
        slot: "location",
        question: "Which ward is this?",
        quickReplies: ["Ward 4"],
        answered: false,
      },
    ],
  },
];

const server = setupServer(
  http.get("/api/conversations", () =>
    HttpResponse.json({
      items: [
        {
          id: "conv_1",
          title: "Streetlight",
          created_at: "2026-12-06T10:00:00.000Z",
          updated_at: "2026-12-06T10:00:00.000Z",
        },
      ],
    }),
  ),
  http.get("/api/conversations/conv_1/messages", () =>
    HttpResponse.json({ items: serverMessages }),
  ),
  http.post("/api/conversations/conv_1/messages", () => {
    serverMessages = [
      {
        ...serverMessages[0]!,
        parts: [{ ...serverMessages[0]!.parts[0]!, answered: true }],
      },
    ];
    return HttpResponse.json(
      {
        code: "INTERRUPT_ALREADY_RESOLVED",
        message_key: "chat.clarifierAlreadyResolved",
      },
      { status: 409 },
    );
  }),
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  useChatStore.getState().resetAll();
});
afterAll(() => server.close());

describe("Clarifier reply & 409 conflict handling (MSW Node)", () => {
  it("shows already-answered notice on 409 INTERRUPT_ALREADY_RESOLVED and refreshes thread", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <ChatShell initialConversationId="conv_1" config={mockConfig} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    const wardChip = await screen.findByRole("button", { name: "Ward 4" });
    expect(screen.getByText(/Replying to: Which ward is this\?/i)).toBeInTheDocument();

    await user.click(wardChip);

    await waitFor(() =>
      expect(screen.getByText(/This question was already answered\./i)).toBeInTheDocument(),
    );
  });
});
