import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeResponse, PortalConfig } from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import enCatalog from "@/shared/i18n/en.json";
import { ProfileView } from "./ProfileView";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const baseMe: MeResponse = {
  user_id: "u1",
  phone_masked: "+91 ••••• •3210",
  display_name: "Asha",
  preferred_locale: "en",
  preferred_voice_locale: "hi",
  default_location: {},
  profile_extra: {},
  consent_version: "v1",
  notification_prefs: { whatsapp: true, sms: true, in_app: true },
};

const enterpriseConfig: PortalConfig = {
  portalName: { en: "janSahayak • Enterprise Ops" },
  welcomeTitle: { en: "Welcome" },
  welcomeBody: { en: "Help" },
  quickActions: [],
  supportedLanguages: ["en", "hi"],
  uploadLimits: { imageMB: 10, audioSeconds: 90, maxImages: 4 },
  showEta: true,
  disclaimer: "Demo",
  cartridgeId: "enterprise-ops-v1",
  auth: { method: "phone_last4", demoBanner: true, consentVersion: "v1" },
  features: {
    voiceReplies: true,
    onboardingProfile: true,
    browserTts: false,
    pwaInstallPrompt: false,
  },
  location: {
    levels: [{ id: "region", label: { en: "Region" }, source: "api", required: false }],
  },
  profileFields: [
    {
      id: "account_order_id",
      label: { en: "Account / Order ID" },
      kind: "text",
      optional: true,
    },
  ],
};

describe("ProfileView config-driven fields & cartridge agility", () => {
  beforeEach(() => {
    usePortalPreferences.setState({ locale: "en", voiceLocale: "hi" });
  });

  it("renders Enterprise Region and Account / Order ID with no District or Block labels", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <ProfileView me={baseMe} config={enterpriseConfig} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText("Region")).toBeInTheDocument();
    expect(screen.getByLabelText("Account / Order ID")).toBeInTheDocument();
    expect(screen.queryByLabelText(/District/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Block/i)).not.toBeInTheDocument();
  });

  it("validates display_name and rolls back optimistic update on PATCH error", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["me"], baseMe);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/me") && init?.method === "PATCH") {
        return new Response(JSON.stringify({ code: "SERVER_ERROR", message_key: "errors.server" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("/api/tickets")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <ProfileView me={baseMe} config={enterpriseConfig} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    const nameInput = screen.getByLabelText(/Personal info/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Updated Name");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() =>
      expect(screen.getByText(/Something went wrong\. Please try again\./i)).toBeInTheDocument(),
    );
    expect(qc.getQueryData<MeResponse>(["me"])?.display_name).toBe("Asha");
    fetchSpy.mockRestore();
  });

  it("defaults listening voice language to Hindi and updates it separately from display language", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["me"], baseMe);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/me") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...baseMe, ...body }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("/api/tickets")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <ProfileView me={baseMe} config={enterpriseConfig} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    const voiceSelect = screen.getByLabelText(/Listening language \(voice\)/i) as HTMLSelectElement;
    expect(voiceSelect.value).toBe("hi");

    await user.selectOptions(voiceSelect, "en");
    expect(usePortalPreferences.getState().voiceLocale).toBe("en");
    expect(usePortalPreferences.getState().locale).toBe("en");

    await waitFor(() => {
      const patchCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u).startsWith("/api/me") && init?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      expect(String(patchCall?.[1]?.body)).toContain('"preferred_voice_locale":"en"');
    });

    fetchSpy.mockRestore();
  });
});
