import { describe, expect, it } from "vitest";
import { briefComplaintTitle, complaintTextParts, splitComplaintSummary, summaryOnlyReplies } from "./complaintText";

describe("officer case summaries", () => {
  it("keeps the water complaint in the queue and the bill in the case history", () => {
    const issue = "No drinking water supply in Ward 12 Gomti Nagar for the past 3 days.";
    const reply = "Here is my bill W-7788 | [Media]: Water Consumer ID W-7788";
    const summary = `${issue} [Citizen Follow-up]: ${reply}`;
    expect(briefComplaintTitle(summary)).toBe(issue);
    expect(splitComplaintSummary(summary)).toEqual({ original: issue, updates: [reply] });
    expect(complaintTextParts(reply)).toEqual([
      { kind: "text", value: "Here is my bill W-7788" },
      { kind: "media", value: "Water Consumer ID W-7788" },
    ]);
    expect(summaryOnlyReplies([reply, "Older response"], [reply], false)).toEqual(["Older response"]);
    expect(summaryOnlyReplies([reply.slice(0, 30)], [reply], true)).toEqual([]);
    expect(summaryOnlyReplies(["Here is my bill"], [reply], false)).toEqual(["Here is my bill"]);
  });

  it("makes a brief Hindi title while retaining the entire original for the case file", () => {
    const first = "हमारे गाँव में तीन दिन से पानी नहीं आ रहा है।";
    const summary = first + " कृपया हैंडपंप ठीक कराएँ।";
    expect(briefComplaintTitle(summary)).toBe(first);
    expect(splitComplaintSummary(summary).original).toBe(summary);
    expect(briefComplaintTitle("गाँव में पानी की समस्या ".repeat(20))).toMatch(/…$/u);
  });

  it("uses the service fallback for empty and evidence-only titles", () => {
    for (const summary of [null, "[Citizen Follow-up]: Uploaded my bill", "[Media]: Attached document bill.txt"]) {
      expect(briefComplaintTitle(summary)).toBe("");
    }
  });
});
