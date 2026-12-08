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
    { summary: "Broken road near school", kind: "original", created_at: "2026-01-01T00:00:00Z" },
    { summary: "Pothole near market", kind: "merged", created_at: "2026-01-02T00:00:00Z" },
  ] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><NextIntlClientProvider locale="en" messages={en}><CaseReportsButton caseId="JS-123" count={2} /></NextIntlClientProvider></QueryClientProvider>);
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "View report summaries from 2 reporters" }));
  expect(await screen.findByText("Broken road near school")).toBeInTheDocument();
  expect(screen.getByText("Pothole near market")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledOnce();
});
