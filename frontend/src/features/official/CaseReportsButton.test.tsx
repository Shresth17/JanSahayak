import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import en from "@/shared/i18n/en.json";
import { CaseReportsView } from "./CaseReportsButton";

afterEach(() => vi.unstubAllGlobals());

it("opens one linked complaint, records its review, and closes only that submission", async () => {
  const original = { report_id: null, details: null, closed_by: null, closed_at: null, summary: "Broken road near school", kind: "original", created_at: "2026-01-01T00:00:00Z" };
  const linked = { ...original, report_id: "east", kind: "merged", summary: "Pothole near market",
    details: { ward_or_gp: "Ward 7", citizen_text: "The drain floods every morning" } };
  const sibling = { ...linked, report_id: "west", summary: "Pothole near clinic" };
  const state = { ...linked, review_started_at: null as string | null, review_started_by: "", resolution_notes: "", closed_by: null as string | null, closed_at: null as string | null };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/east/review")) {
      Object.assign(state, { review_started_at: linked.created_at, review_started_by: "Officer A" });
      return Response.json({ reviewed: true });
    }
    if (url.endsWith("/east/close")) {
      Object.assign(state, { closed_by: "Officer A", closed_at: linked.created_at,
        resolution_notes: JSON.parse(String(init?.body)).resolution_notes });
      return Response.json({ closed: true });
    }
    return Response.json({ reports: [original, state, sibling] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onBack = vi.fn();
  render(<QueryClientProvider client={client}><NextIntlClientProvider locale="en" messages={en}>
    <CaseReportsView caseId="JS-123" count={2} canReview sessionKey="Officer A" onBack={onBack} />
  </NextIntlClientProvider></QueryClientProvider>);
  const row = (await screen.findByText(linked.summary)).closest("article")!;
  expect(screen.queryByText("Ward 7")).not.toBeInTheDocument();
  fireEvent.click(within(row).getByRole("button"));
  expect(await screen.findByText(/Review started by Officer A/)).toBeInTheDocument();
  expect(screen.getByText("Ward 7")).toBeInTheDocument();
  expect(screen.getByText(linked.details.citizen_text)).toBeInTheDocument();
  expect(screen.queryByText(sibling.summary)).not.toBeInTheDocument();
  const close = screen.getByRole("button", { name: "Close this linked complaint" });
  expect(close).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Pipe repaired at the market" } });
  fireEvent.click(close);
  fireEvent.click(screen.getByRole("button", { name: "Confirm closure" }));
  expect(await screen.findByText(/Closed by Officer A/)).toBeInTheDocument();
  expect(screen.getByText("Pipe repaired at the market")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to linked complaints" }));
  expect(await screen.findByText(/1 linked complaint awaits closure/)).toBeInTheDocument();
  expect(within(screen.getByText(sibling.summary).closest("article")!).getByText("Awaiting officer review")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to master case" }));
  expect(onBack).toHaveBeenCalledOnce();
});
