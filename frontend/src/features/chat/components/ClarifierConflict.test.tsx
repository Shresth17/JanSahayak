import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import enCatalog from "@/shared/i18n/en.json";
import type { PortalConfig } from "@/core/api/schemas";
import { ChatShell } from "./ChatShell";
import { useChatStore } from "../stores/chatStore";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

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
  cleanup();
  server.resetHandlers();
  router.replace.mockClear();
  useChatStore.getState().resetAll();
});
afterAll(() => server.close());

function renderThread(id: string, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
        <ChatShell initialConversationId={id} config={mockConfig} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("unavailable conversation links", () => {
  it("blocks sending while checking the URL and returns home on a history 404", async () => {
    server.use(http.get("/api/conversations/gone/messages", () =>
      HttpResponse.json({ code: "NOT_FOUND", message_key: "errors.notFound" }, { status: 404 }),
    ));
    const qc = new QueryClient();
    qc.setQueryData(["conversation-messages", "gone"], { items: [] });
    renderThread("gone", qc);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
  });

  it("opens an owned deep link even when it is absent from the conversation list", async () => {
    server.use(http.get("/api/conversations", () => HttpResponse.json({ items: [] })));
    renderThread("conv_1");
    expect(await screen.findByRole("button", { name: "Ward 4" })).toBeEnabled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("rechecks the thread when a send discovers it no longer exists", async () => {
    let deleted = false;
    const missing = () => HttpResponse.json({ code: "NOT_FOUND", message_key: "errors.notFound" }, { status: 404 });
    server.use(
      http.get("/api/conversations/removed/messages", () => deleted ? missing() : HttpResponse.json({ items: [] })),
      http.post("/api/conversations/removed/messages", () => {
        deleted = true;
        return missing();
      }),
    );
    const user = userEvent.setup();
    renderThread("removed");
    await user.type(await screen.findByRole("textbox"), "The water supply has stopped.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});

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
