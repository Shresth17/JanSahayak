import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PortalConfig } from "@/core/api/schemas";
import enCatalog from "@/shared/i18n/en.json";
import { ComplaintDetailView } from "./ComplaintDetailView";

const baseConfig: PortalConfig = {
  portalName: "janSahayak",
  welcomeTitle: { en: "Welcome" },
  welcomeBody: { en: "Help" },
  quickActions: [],
  supportedLanguages: ["en", "hi"],
  uploadLimits: { imageMB: 5, audioSeconds: 60, maxImages: 3 },
  showEta: true,
  disclaimer: "Demo",
  cartridgeId: "up-jansunwai-1076",
  auth: { method: "phone_last4", demoBanner: true, consentVersion: "v1" },
  features: {
    voiceReplies: true,
    onboardingProfile: true,
    browserTts: false,
    pwaInstallPrompt: false,
  },
  location: { levels: [] },
  profileFields: [],
};

const server = setupServer(
  http.get("/api/tickets/JS-777", () =>
    HttpResponse.json({
      trackingId: "JS-777",
      masterIncidentId: "INC-2026-99",
      status: "reopened_escalated",
      createdAt: "2026-12-06T09:00:00.000Z",
      primaryDepartment: { id: "d1", label: "Public Works" },
      secondaryDepartments: [{ id: "d2", label: "Sanitation" }],
      eta: { value: 2, unit: "days" },
      corroboratingCitizens: 5,
      reopened: true,
      escalation: {
        currentIndex: 1,
        steps: [
          { id: "s1", label: "Field Officer", state: "done" },
          {
            id: "s2",
            label: "Senior Nodal Officer",
            due: { value: 2, unit: "days" },
            state: "current",
          },
          {
            id: "s3",
            label: "Appellate Authority",
            due: { value: 5, unit: "days" },
            state: "upcoming",
          },
        ],
      },
      timeline: [{ at: "2026-12-06T09:00:00.000Z", status: "reopened_escalated" }],
    }),
  ),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("ComplaintDetailView", () => {
  it("renders escalation ladder, joint departments, and corroborating citizens", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
          <ComplaintDetailView trackingId="JS-777" config={baseConfig} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("JS-777")).toBeInTheDocument();
    expect(screen.getByText("Public Works")).toBeInTheDocument();
    expect(screen.getByText("Sanitation")).toBeInTheDocument();
    expect(screen.getByText(/5 other citizens reported this/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Step 2 of 3: Senior Nodal Officer — due in about 2 days/i),
    ).toBeInTheDocument();
  });

  it("asks for confirmation before closing and then shows the closed status", async () => {
    let submitted = 0;
    server.use(http.post("/api/tickets/JS-777/close", () => {
      submitted += 1;
      return HttpResponse.json({
        trackingId: "JS-777", masterIncidentId: "INC-2026-99", status: "closed",
        createdAt: "2026-12-06T09:00:00.000Z", primaryDepartment: { id: "d1", label: "Public Works" },
        secondaryDepartments: [], timeline: [], verificationState: "satisfied",
      });
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={qc}><NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}><ComplaintDetailView trackingId="JS-777" config={baseConfig} /></NextIntlClientProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "My problem is solved" }));
    expect(submitted).toBe(0);
    expect(screen.getByText(/updates its status for everyone who reported it/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Yes, close complaint" }));
    await waitFor(() => expect(submitted).toBe(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "My problem is solved" })).not.toBeInTheDocument());
  });
});
