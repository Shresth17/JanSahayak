import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/core/api/errors";
import type { PortalConfig } from "@/core/api/schemas";
import en from "@/shared/i18n/en.json";
import hi from "@/shared/i18n/hi.json";
import { GuidedLoginWizard } from "./GuidedLoginWizard";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/core/api/http", () => ({ apiFetch: api }));
const config = {
  auth: { method: "phone_last4", consentVersion: "v1", demoBanner: true },
  features: { onboardingProfile: true },
  location: {
    levels: [
      { id: "district", label: { en: "District", hi: "जिला" }, source: "api" },
      { id: "block", label: { en: "Block", hi: "ब्लॉक" }, source: "api", parentLevelId: "district" },
    ],
  },
  profileFields: [],
} as unknown as PortalConfig;
let spoken: string[];
let recognition: {
  onresult: ((event: unknown) => void) | null;
  start: () => void;
  abort: () => void;
};

beforeEach(() => {
  api.mockReset();
  spoken = [];
  class MockUtterance {
    text: string;
    lang = "";
    rate = 1;
    voice = null;
    onstart?: () => void;
    onend?: () => void;
    constructor(text: string) {
      this.text = text;
    }
  }
  class MockRecognition {
    onresult = null;
    onerror = null;
    onend = null;
    lang = "";
    interimResults = false;
    continuous = false;
    start() {
      recognition = { onresult: this.onresult, start: () => {}, abort: () => {} };
    }
    abort() {}
  }
  vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
  vi.stubGlobal("speechSynthesis", {
    cancel: vi.fn(),
    getVoices: () => [],
    speak: (u: MockUtterance) => {
      spoken.push(u.text);
      u.onstart?.();
      setTimeout(() => u.onend?.(), 0);
    },
  });
  vi.stubGlobal("SpeechRecognition", MockRecognition);
});
afterEach(() => {
  vi.unstubAllGlobals();
});
function setup() {
  const done = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <GuidedLoginWizard config={config} onComplete={done} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { done, user: userEvent.setup() };
}
async function phoneAndPin(user: ReturnType<typeof userEvent.setup>, code = "3210") {
  await user.type(screen.getByLabelText("Mobile number"), "9876543210");
  await user.type(screen.getByLabelText("Access code"), code);
  await user.click(screen.getByRole("button", { name: "Next" }));
}
describe("GuidedLoginWizard", () => {
  it("asks for the number on arrival, then the PIN, then the name after one forward press", async () => {
    api.mockResolvedValue({ user_id: "u", is_new_user: true });
    const { user } = setup();
    expect(screen.getByRole("heading")).toHaveTextContent(en.auth.wizard.promptPhone);
    expect(
      screen.queryByRole("button", { name: /^(Start|Listen|[0-9])$/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Access code")).not.toBeInTheDocument();
    await waitFor(() => expect(spoken).toEqual([hi.auth.wizard.promptPhone]));
    await user.type(screen.getByLabelText("Mobile number"), "9876543210");
    await waitFor(() => expect(spoken).toContain(hi.auth.wizard.promptPin));
    await user.type(screen.getByLabelText("Access code"), "3210");
    expect(api).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(api).toHaveBeenCalledWith("/api/auth/login", expect.anything(), {
      method: "POST",
      body: { phone_e164: "+919876543210", access_code: "3210", consent_version: "v1" },
    });
    await waitFor(() => expect(spoken).toContain(hi.auth.wizard.promptName));
  });
  it("retries a blocked opening prompt within the first ordinary interaction", async () => {
    const synth = window.speechSynthesis;
    const attempt = vi.spyOn(synth, "speak").mockImplementationOnce((utterance) => {
      utterance.onerror?.call(utterance, {} as SpeechSynthesisErrorEvent);
    });
    const { user } = setup();
    await screen.findByText(en.auth.wizard.voiceBlocked);
    await user.click(screen.getByLabelText("Mobile number"));
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(spoken).toEqual([hi.auth.wizard.promptPhone]);
    expect(attempt.mock.calls.every(([u]) => u.lang === "hi-IN")).toBe(true);
  });
  it("captures a spoken phone number", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Speak your answer" }));
    act(() =>
      recognition.onresult?.({ results: [{ isFinal: true, 0: { transcript: "९८७६५४३२१०" } }] }),
    );
    expect(screen.getByLabelText("Mobile number")).toHaveValue("9876543210");
  });
  it("reports an invalid PIN and remains on the PIN step", async () => {
    api.mockRejectedValue(
      new AppError({ status: 401, code: "AUTH_INVALID_CREDENTIALS", messageKey: "errors.server" }),
    );
    const { user } = setup();
    await phoneAndPin(user, "9999");
    expect(await screen.findByRole("alert")).toHaveTextContent("code does not match");
    await waitFor(() => expect(spoken.some((s) => s.includes("पिन मेल नहीं"))).toBe(true));
    expect(screen.getByLabelText("Access code")).toBeInTheDocument();
  });
  it("shows a cooldown after rate limiting", async () => {
    api.mockRejectedValue(
      new AppError({
        status: 429,
        code: "AUTH_RATE_LIMITED",
        messageKey: "errors.rateLimited",
        retryAfterS: 30,
      }),
    );
    const { user } = setup();
    await phoneAndPin(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(/wait .* seconds/);
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
  it("lets a new user continue if profile saving fails", async () => {
    api.mockImplementation(async (url: string) => {
      if (url === "/api/auth/login") return { user_id: "u", is_new_user: true };
      if (url === "/api/geo/district") return [];
      throw new Error("offline");
    });
    const { user, done } = setup();
    await phoneAndPin(user);
    await user.click(await screen.findByRole("button", { name: "Skip" }));
    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be saved");
    await user.click(screen.getByRole("button", { name: "Continue to chat anyway" }));
    expect(done).toHaveBeenCalledWith(true);
  });
  it("finishes immediately for a returning user", async () => {
    api.mockResolvedValue({ user_id: "u", is_new_user: false });
    const { user, done } = setup();
    await phoneAndPin(user);
    await waitFor(() => expect(done).toHaveBeenCalledWith(false));
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
  });
  it("saves a new user's name, district and block", async () => {
    api.mockImplementation(async (url: string) => {
      if (url === "/api/auth/login") return { user_id: "u", is_new_user: true };
      if (url === "/api/geo/district") return [{ id: "lucknow", label: "Lucknow" }];
      if (url === "/api/geo/block?parent_id=lucknow")
        return [{ id: "lko-chinhat", label: "Chinhat" }];
      if (url === "/api/me")
        return {
          user_id: "u",
          phone_masked: "xxxx3210",
          preferred_locale: "en",
          preferred_voice_locale: "hi",
          default_location: {},
          profile_extra: {},
        };
      throw new Error(url);
    });
    const { user, done } = setup();
    await phoneAndPin(user);
    await user.type(await screen.findByLabelText("Your name"), "Sita");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(await screen.findByRole("button", { name: "लखनऊ Lucknow" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(await screen.findByRole("button", { name: "चिनहट Chinhat" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(api).toHaveBeenCalledWith(
      "/api/me",
      expect.anything(),
      expect.objectContaining({
        body: expect.objectContaining({
          display_name: "Sita",
          default_location: { district: "lucknow", block: "lko-chinhat" },
        }),
      }),
    );
  });
  it("skips dependent blocks when district is skipped", async () => {
    api.mockImplementation(async (url: string) =>
      url === "/api/auth/login"
        ? { user_id: "u", is_new_user: true }
        : url === "/api/me"
          ? {
              user_id: "u",
              phone_masked: "xxxx3210",
              preferred_locale: "en",
              default_location: {},
              profile_extra: {},
            }
          : [],
    );
    const { user, done } = setup();
    await phoneAndPin(user);
    await user.click(await screen.findByRole("button", { name: "Skip" }));
    await user.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(api.mock.calls.some(([url]) => String(url).startsWith("/api/geo/block"))).toBe(false);
  });
});
