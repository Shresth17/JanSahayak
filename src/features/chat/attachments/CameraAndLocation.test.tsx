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
import { ChatShell } from "../components/ChatShell";
import { AttachmentMenu } from "./AttachmentMenu";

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

const server = setupServer(
  http.get("/api/conversations", () =>
    HttpResponse.json({
      items: [
        {
          id: "conv_loc_test",
          title: "Test",
          created_at: "2026-12-07T00:00:00Z",
          updated_at: "2026-12-07T00:00:00Z",
        },
      ],
    }),
  ),
  http.get("/api/conversations/conv_loc_test/messages", () =>
    HttpResponse.json({ items: [] }),
  ),
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

describe("Composer always-visible location button & live camera modal", () => {
  it("renders the add location button alongside the mic button without requiring an image and captures GPS", async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 26.8467,
          longitude: 80.9462,
          accuracy: 15,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: 1700000000000,
        toJSON: () => ({}),
      });
    });

    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <NextIntlClientProvider locale="en" messages={enCatalog as unknown as AbstractIntlMessages}>
        <QueryClientProvider client={qc}>
          <ChatShell initialConversationId="conv_loc_test" config={mockConfig} />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );

    const locBtn = await screen.findByRole("button", { name: "Add my current location" });
    expect(locBtn).toBeInTheDocument();
    expect(locBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(locBtn);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);

    expect(await screen.findByText(/Current location attached \(±15m\)/)).toBeInTheDocument();
    const activeLocBtn = screen.getByRole("button", { name: "Remove current location", pressed: true });
    expect(activeLocBtn).toBeInTheDocument();

    await user.click(activeLocBtn);
    expect(screen.queryByText(/Current location attached/)).not.toBeInTheDocument();
  });

  it("opens the camera capture modal on Take photo and stops camera tracks on close", async () => {
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream);

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();

    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={enCatalog as unknown as AbstractIntlMessages}>
        <AttachmentMenu
          config={mockConfig}
          staged={[]}
          onAdd={vi.fn()}
          onError={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Add photo or file" }));
    await user.click(screen.getByRole("menuitem", { name: "Take photo" }));

    const dialog = await screen.findByRole("dialog", { name: "Take photo" });
    expect(dialog).toBeInTheDocument();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Close camera" }));
    await waitFor(() => expect(stopTrack).toHaveBeenCalledTimes(1));
  });

  it("shows fallback file upload inside the camera modal when camera permission is unavailable", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException("Permission denied", "NotAllowedError")),
      },
    });

    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={enCatalog as unknown as AbstractIntlMessages}>
        <AttachmentMenu
          config={mockConfig}
          staged={[]}
          onAdd={vi.fn()}
          onError={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Add photo or file" }));
    await user.click(screen.getByRole("menuitem", { name: "Take photo" }));

    expect(
      await screen.findByText(/Camera permission was denied or no camera was found/i),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Choose image file" }).length).toBeGreaterThanOrEqual(1);
  });
});
