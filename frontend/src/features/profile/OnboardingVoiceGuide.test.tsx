import * as React from "react";
import { fireEvent, render, screen, act, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/shared/i18n/en.json";
import { OnboardingVoiceGuide } from "./OnboardingVoiceGuide";

describe("onboarding voice guide", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts a Hindi guide and allows stopping and replaying it", async () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    class Utterance {
      lang = "";
      rate = 1;
      voice = null;
      constructor(public text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.stubGlobal("speechSynthesis", { speak, cancel, getVoices: () => [] });
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <OnboardingVoiceGuide />
      </NextIntlClientProvider>,
    );

    await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    expect(speak.mock.calls[0]?.[0].lang).toBe("hi-IN");
    expect(speak.mock.calls[0]?.[0].text).toContain("प्रोफ़ाइल");
    fireEvent.click(screen.getByRole("button", { name: "Stop voice guide" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Play Hindi voice guide" }));
    expect(speak).toHaveBeenCalledTimes(2);
    unmount();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("offers a manual retry if automatic playback does not start", () => {
    vi.useFakeTimers();
    class Utterance {}
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <OnboardingVoiceGuide />
      </NextIntlClientProvider>,
    );
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByRole("button", { name: "Play Hindi voice guide" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Press the speaker to listen");
  });
});
