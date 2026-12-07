import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enCatalog from "@/shared/i18n/en.json";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { useAudioPlaybackStore } from "../audio/audioPlaybackStore";
import { MessagePartView } from "./index";

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("Rich chat cards & Listen control", () => {
  beforeEach(() => {
    useAudioPlaybackStore.getState().stopAll();
    usePortalPreferences.setState({ locale: "en", voiceLocale: "hi" });
  });

  it("renders clarifier with quick replies, Listen button, and locks when answered", async () => {
    const user = userEvent.setup();
    const onQuickReply = vi.fn();

    const { rerender } = renderWithIntl(
      <MessagePartView
        part={{
          kind: "clarifier",
          interruptId: "int_42",
          slot: "location",
          question: "Which area is affected?",
          quickReplies: ["Chinhat", "Gomti Nagar"],
          answered: false,
          audioUrl: "data:audio/wav;base64,UklGRg==",
        }}
        ctx={{
          conversationId: "c1",
          messageId: "m1",
          isCitizen: false,
          onQuickReply,
        }}
      />,
    );

    expect(screen.getByText(/Asked once so your request reaches the right team/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Listen/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Chinhat" }));
    expect(onQuickReply).toHaveBeenCalledWith("Chinhat", {
      messageId: "m1",
      interruptId: "int_42",
      slot: "location",
    });

    rerender(
      <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
        <MessagePartView
          part={{
            kind: "clarifier",
            interruptId: "int_42",
            slot: "location",
            question: "Which area is affected?",
            quickReplies: ["Chinhat", "Gomti Nagar"],
            answered: true,
            audioUrl: "data:audio/wav;base64,UklGRg==",
          }}
          ctx={{ conversationId: "c1", messageId: "m1", isCitizen: false }}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByText(/Response recorded/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Chinhat" })).not.toBeInTheDocument();
  });

  it("renders ticket receipt with primary + joint departments, folded count, Listen button, and hours/days ETA", () => {
    const { rerender } = renderWithIntl(
      <MessagePartView
        part={{
          kind: "ticket_receipt",
          trackingId: "OPS-100200",
          masterIncidentId: "INC-99",
          primaryDepartment: { id: "d1", label: "Fulfillment Ops" },
          secondaryDepartments: [{ id: "d2", label: "Regional Dispatch" }],
          eta: { value: 4, unit: "hours" },
          status: "routed",
          corroboratingCitizens: 5,
          folded: true,
          audioUrl: "data:audio/wav;base64,UklGRg==",
        }}
        ctx={{ conversationId: "c1", messageId: "m2", isCitizen: false, showEta: true }}
      />,
    );

    expect(screen.getByText("OPS-100200")).toBeInTheDocument();
    expect(screen.getByText("Fulfillment Ops")).toBeInTheDocument();
    expect(screen.getByText("Regional Dispatch")).toBeInTheDocument();
    expect(screen.getByText(/Joint with/i)).toBeInTheDocument();
    expect(screen.getByText(/about 4 hours/i)).toBeInTheDocument();
    expect(screen.getByText(/5 other citizens reported this/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Listen/i })).toBeInTheDocument();

    rerender(
      <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
        <MessagePartView
          part={{
            kind: "ticket_receipt",
            trackingId: "JS-100201",
            primaryDepartment: { id: "d1", label: "Civic Water" },
            secondaryDepartments: [],
            eta: { value: 3, unit: "days" },
            status: "routed",
          }}
          ctx={{
            conversationId: "c1",
            messageId: "m3",
            isCitizen: false,
            showEta: true,
            browserTts: false,
          }}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByText(/about 3 days/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Listen/i })).not.toBeInTheDocument();
  });

  it("uses neutral escalation wording without internal terms", () => {
    renderWithIntl(
      <MessagePartView
        part={{
          kind: "status_update",
          trackingId: "JS-55",
          from: "closed",
          to: "reopened_escalated",
          escalated: true,
        }}
        ctx={{ conversationId: "c1", messageId: "m4", isCitizen: false }}
      />,
    );

    expect(
      screen.getByText(/Your case was re-opened and sent to a senior officer/i),
    ).toBeInTheDocument();
  });

  it("displays text in top-bar text locale while speaking in Profile voiceLocale (default Hindi)", async () => {
    const user = userEvent.setup();
    const speakMock = vi.fn();
    const origSynth = window.speechSynthesis;
    const origUtterance = globalThis.SpeechSynthesisUtterance;

    class MockUtterance {
      text: string;
      lang = "";
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      configurable: true,
      value: MockUtterance,
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [{ lang: "hi-IN" }, { lang: "en-IN" }],
        speak: speakMock,
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    try {
      const { rerender } = renderWithIntl(
        <MessagePartView
          part={{
            kind: "text",
            text: "आपकी शिकायत दर्ज कर ली गई है।",
            text_i18n: {
              hi: "आपकी शिकायत दर्ज कर ली गई है।",
              en: "Your request has been logged.",
            },
          }}
          ctx={{ conversationId: "c1", messageId: "m5", isCitizen: false, browserTts: true }}
        />,
      );

      // Top-bar text language is English -> screen displays English text
      expect(screen.getByText("Your request has been logged.")).toBeInTheDocument();
      expect(screen.queryByText("आपकी शिकायत दर्ज कर ली गई है।")).not.toBeInTheDocument();

      // Default listening language is Hindi -> Listen speaks Hindi
      await user.click(screen.getByRole("button", { name: /Listen/i }));
      expect(speakMock).toHaveBeenCalledTimes(1);
      expect(speakMock.mock.calls[0]?.[0]?.text).toBe("आपकी शिकायत दर्ज कर ली गई है।");
      expect(speakMock.mock.calls[0]?.[0]?.lang).toBe("hi-IN");

      // Switching text locale to Hindi updates displayed text without changing voiceLocale
      usePortalPreferences.getState().setLocale("hi");
      rerender(
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <MessagePartView
            part={{
              kind: "text",
              text: "आपकी शिकायत दर्ज कर ली गई है।",
              text_i18n: {
                hi: "आपकी शिकायत दर्ज कर ली गई है।",
                en: "Your request has been logged.",
              },
            }}
            ctx={{ conversationId: "c1", messageId: "m5", isCitizen: false, browserTts: true }}
          />
        </NextIntlClientProvider>,
      );
      expect(screen.getByText("आपकी शिकायत दर्ज कर ली गई है।")).toBeInTheDocument();
      expect(usePortalPreferences.getState().voiceLocale).toBe("hi");

      // Legacy message without text_i18n still displays and speaks in English when both locales are English
      usePortalPreferences.setState({ locale: "en", voiceLocale: "en" });
      speakMock.mockClear();
      rerender(
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <MessagePartView
            part={{
              kind: "text",
              text: "आपकी शिकायत दर्ज कर ली गई है और संबंधित विभाग को भेज दी गई है।",
            }}
            ctx={{ conversationId: "c1", messageId: "m_legacy", isCitizen: false, browserTts: true }}
          />
        </NextIntlClientProvider>,
      );
      expect(
        screen.getByText("Your request has been logged and routed to the concerned team."),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /Listen/i }));
      expect(speakMock).toHaveBeenCalledTimes(1);
      expect(speakMock.mock.calls[0]?.[0]?.text).toBe(
        "Your request has been logged and routed to the concerned team.",
      );
      expect(speakMock.mock.calls[0]?.[0]?.lang).toBe("en-IN");
    } finally {
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: origSynth,
      });
      Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
        configurable: true,
        value: origUtterance,
      });
    }
  });
});
