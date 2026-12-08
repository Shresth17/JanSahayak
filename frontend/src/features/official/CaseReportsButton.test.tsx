import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import en from "@/shared/i18n/en.json";
import { CaseReportsButton } from "./CaseReportsButton";

afterEach(() => vi.unstubAllGlobals());

it("opens and displays original and merged report summaries", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ reports: [
    { report_id: "first", details: null, closed_by: null, closed_at: null, summary: "Broken road near school", kind: "original", created_at: "2026-01-01T00:00:00Z" },
    { report_id: "second", details: { ward_or_gp: "Ward 7", citizen_text: "The drain floods every morning" }, closed_by: null, closed_at: null, summary: "Pothole near market", kind: "merged", created_at: "2026-01-02T00:00:00Z" },
  ] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><NextIntlClientProvider locale="en" messages={en}><CaseReportsButton caseId="JS-123" count={2} /></NextIntlClientProvider></QueryClientProvider>);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "View complaints from 2 reporters" }));
  expect(await screen.findByText("Broken road near school")).toBeInTheDocument();
  expect(screen.getByText("Pothole near market")).toBeInTheDocument();
  expect(screen.getByText("Ward 7")).toBeInTheDocument();
  expect(screen.getByText("The drain floods every morning")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Close this linked complaint" })).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledOnce();
  fetchMock.mockResolvedValueOnce(Response.json({ closed: true }))
    .mockResolvedValueOnce(Response.json({ reports: [
      { report_id: "second", details: null, kind: "merged", summary: "Pothole near market",
        created_at: "2026-01-02T00:00:00Z", closed_by: "Officer A", closed_at: "2026-01-03T00:00:00Z" },
    ] }));
  fireEvent.click(screen.getByRole("button", { name: "Close this linked complaint" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm closure" }));
  expect(await screen.findByText(/Closed by Officer A/)).toBeInTheDocument();
  expect(screen.getByText("No linked complaints await closure.")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/official/cases/JS-123/reports/second/close", expect.objectContaining({ method: "POST" }));
});
