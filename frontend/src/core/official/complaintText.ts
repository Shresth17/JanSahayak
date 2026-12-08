export function splitComplaintSummary(summary?: string | null) {
  const [original = "", ...updates] = (summary ?? "").split(/\s*\[citizen follow[- ]up\]\s*:\s*/iu);
  return { original: original.trim(), updates: updates.map((text) => text.trim()).filter(Boolean) };
}

export function complaintTextParts(text: string) {
  return text.split(/\s+\|\s+/u).flatMap<{ kind: "text" | "media" | "audio"; value: string }>((chunk) => {
    const value = chunk.trim();
    if (!value) return [];
    const marker = /^(?:\[(media|audio)\]\s*:|(media|audio):)\s*/iu.exec(value);
    if (!marker) return [{ kind: "text" as const, value }];
    const kind = (marker[1] ?? marker[2])?.toLowerCase() === "audio" ? "audio" as const : "media" as const;
    return [{ kind, value: value.slice(marker[0].length).trim() }];
  });
}

export function briefComplaintTitle(summary?: string | null): string {
  const { original } = splitComplaintSummary(summary);
  const leading = original.split(/(?:\s*\|\s*|\s+(?=\[(?:Media|Audio)\]\s*:))/iu)[0]?.trim() ?? "";
  if (/^(?:\[(?:media|audio)\]\s*:|(?:media|audio):|attached document\s+['"])/iu.test(leading)) return "";
  const text = leading.replace(/\s+/gu, " ");
  const end = /[.!?।](?=\s|$)/u.exec(text);
  const sentence = end && end.index >= 16 ? text.slice(0, end.index + 1) : text;
  const chars = Array.from(sentence);
  if (chars.length <= 110) return sentence;
  const prefix = chars.slice(0, 109).join("");
  return (prefix.replace(/\s+\S*$/u, "") || prefix).trimEnd() + "…";
}

// Old summaries may contain a shortened copy of a reply also saved in the follow-up history.
export function summaryOnlyReplies(updates: string[], replies: (string | null | undefined)[], mayBeTruncated: boolean) {
  return updates.filter((update, index) => !replies.some((reply) => {
    const saved = reply?.trim();
    return saved === update || (mayBeTruncated && index === updates.length - 1 && saved?.startsWith(update));
  }));
}
