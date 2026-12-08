import * as React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalChatMessage } from "@/core/chat/types";
import hi from "@/shared/i18n/hi.json";
import { useAudioPlaybackStore } from "./audioPlaybackStore";
import { LatestReplyButton, MessageListenButton } from "./MessageListenButton";
import { PortalGuideButton } from "./PortalGuideButton";

const question = {
  kind: "clarifier" as const,
  interruptId: "location",
  slot: "location",
  question: "अपनी समस्या का स्थान बताएं।",
};
const reply: LocalChatMessage = {
  id: "agent-1",
  conversation_id: "chat-1",
  role: "agent",
  created_at: "2026-01-15T12:00:00Z",
  parts: [question],
};

function portal(messages: LocalChatMessage[], onChatPage = true) {
  return (
    <React.StrictMode>
      <NextIntlClientProvider locale="hi" messages={hi}>
        <PortalGuideButton onChatPage={onChatPage} />
        {onChatPage && <LatestReplyButton messages={messages} browserTts />}
      </NextIntlClientProvider>
    </React.StrictMode>
  );
}

describe("portal introduction and chat reply controls", () => {
  const speak = vi.fn<(u: SpeechSynthesisUtterance) => void>();
  const cancel = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    vi.stubGlobal("speechSynthesis", { speak, cancel, getVoices: () => [] });
  });
  afterEach(() => {
    cleanup();
    useAudioPlaybackStore.getState().stopAll();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("plays the Hindi introduction once and reserves chat playback for the latest agent reply", () => {
    const view = render(portal([]));
    act(() => vi.advanceTimersByTime(1));
    expect(speak).toHaveBeenCalledTimes(1);
    const introduction = speak.mock.calls[0]![0];
    expect(introduction.lang).toBe("hi-IN");
    expect(introduction.text).toContain("जनसहायक में आपका स्वागत");
    expect(screen.getByRole("button", { name: hi.chat.cards.listenLatestReply })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: hi.nav.stopPortalGuide }));
    expect(cancel).toHaveBeenCalledOnce();
    view.rerender(portal([reply, { ...reply, role: "citizen", id: "citizen-2", parts: [{ kind: "text", text: "मेरा संदेश" }] }]));
    const listen = () => fireEvent.click(screen.getByRole("button", { name: hi.chat.cards.listenLatestReply }));
    listen();
    fireEvent.click(screen.getByRole("button", { name: hi.chat.cards.stopReply }));
    listen();
    expect(speak.mock.calls.map(([u]) => u.text)).toEqual([introduction.text, question.question, question.question]);

    fireEvent.click(screen.getByRole("button", { name: hi.nav.listenPortalGuide }));
    expect(speak.mock.calls.at(-1)?.[0].text).toBe(introduction.text);
    expect(screen.getByRole("button", { name: hi.chat.cards.listenLatestReply })).toHaveAttribute("aria-pressed", "false");
    listen();
    expect(speak.mock.calls.at(-1)?.[0].text).toBe(question.question);
    expect(screen.getByRole("button", { name: hi.nav.listenPortalGuide })).toHaveAttribute("aria-pressed", "false");

    const spoken = speak.mock.calls.length;
    view.rerender(portal([], false));
    view.rerender(portal([reply]));
    act(() => vi.advanceTimersByTime(1));
    expect(speak).toHaveBeenCalledTimes(spoken);
  });

  it("keeps the green button and the reply card in sync as new replies arrive", () => {
    const controls = (messages: LocalChatMessage[]) => (
      <NextIntlClientProvider locale="hi" messages={hi}>
        <LatestReplyButton messages={messages} browserTts />
        <MessageListenButton part={question} messageId={reply.id} browserTts />
      </NextIntlClientProvider>
    );
    const view = render(controls([reply]));
    fireEvent.click(screen.getByRole("button", { name: hi.chat.cards.speakFallback }));
    expect(screen.getByRole("button", { name: hi.chat.cards.stopReply })).toHaveAttribute("aria-pressed", "true");
    const next = { ...reply, id: "agent-2", parts: [{ kind: "text", text: "आपकी शिकायत दर्ज हो गई है।" }] };
    view.rerender(controls([reply, next]));
    fireEvent.click(screen.getByRole("button", { name: hi.chat.cards.stopReply }));
    expect(screen.getByRole("button", { name: hi.chat.cards.speakFallback })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: hi.chat.cards.listenLatestReply }));
    expect(speak.mock.calls.at(-1)?.[0].text).toBe(next.parts[0]?.text);
  });

  it("allows a manual retry when the browser blocks automatic narration", () => {
    render(portal([]));
    act(() => vi.advanceTimersByTime(4001));
    fireEvent.click(screen.getByRole("button", { name: hi.nav.listenPortalGuide }));
    expect(speak).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: hi.nav.stopPortalGuide })).toBeEnabled();
  });
});
