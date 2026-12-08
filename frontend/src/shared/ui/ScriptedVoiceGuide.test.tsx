import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/shared/i18n/en.json";
import { ScriptedVoiceGuide } from "./ScriptedVoiceGuide";

describe("scripted voice guide", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("speaks the supplied Hindi script and stops and replays on request", async () => {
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
        <ScriptedVoiceGuide script="नमस्ते, अपनी समस्या बताएं।" compact />
      </NextIntlClientProvider>,
    );
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    expect(speak.mock.calls[0]?.[0]).toMatchObject({ lang: "hi-IN", text: "नमस्ते, अपनी समस्या बताएं।" });
    fireEvent.click(screen.getByRole("button", { name: "Stop voice guide" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Play Hindi voice guide" }));
    expect(speak).toHaveBeenCalledTimes(2);
    unmount();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("lets the user retry if automatic playback does not start", () => {
    vi.useFakeTimers();
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ScriptedVoiceGuide script="नमस्ते" compact />
      </NextIntlClientProvider>,
    );
    act(() => vi.advanceTimersByTime(4001));
    expect(screen.getByRole("button", { name: "Play Hindi voice guide" })).toBeEnabled();
  });
});
