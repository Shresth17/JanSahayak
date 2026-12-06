import * as React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/core/api/errors";
import { PhoneLastFourProvider } from "@/core/auth/providers/phoneLastFour";
import type { AuthProvider } from "@/core/auth/registry";
import { PhoneLastFourFormatSchema } from "@/core/auth/schemas";
import enCatalog from "@/shared/i18n/en.json";
import { AuthForm } from "./AuthForm";

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("AuthForm", () => {
  it("allows submitting a wrong-but-formatted 4-digit code and shows 401 mismatch", async () => {
    const user = userEvent.setup();
    const provider: AuthProvider = {
      ...PhoneLastFourProvider,
      steps: [
        {
          ...PhoneLastFourProvider.steps[0]!,
          schema: PhoneLastFourFormatSchema,
          submit: vi.fn(async () => {
            throw new AppError({
              status: 401,
              code: "AUTH_INVALID_CREDENTIALS",
              messageKey: "auth.providers.phoneLast4.invalidCredentials",
            });
          }),
        },
      ],
    };

    renderWithIntl(
      <AuthForm provider={provider} consentVersion="dpdp-v1.0" onSuccess={vi.fn()} />,
    );

    const submitBtn = screen.getByRole("button", { name: /Enter portal/i });
    expect(submitBtn).toBeDisabled();

    await user.type(screen.getByLabelText(/^Mobile number$/i), "9876543210");
    await user.type(screen.getByLabelText(/^Last 4 digits/i), "9999");
    await user.click(screen.getByRole("checkbox"));

    await waitFor(() => expect(submitBtn).toBeEnabled());
    await user.click(submitBtn);

    expect(
      await screen.findByText(/The details don't match\. Check the last 4 digits of your number\./i),
    ).toBeInTheDocument();
  });

  it("shows 429 rate-limit countdown and disables submit", async () => {
    const user = userEvent.setup();
    const provider: AuthProvider = {
      ...PhoneLastFourProvider,
      steps: [
        {
          ...PhoneLastFourProvider.steps[0]!,
          submit: vi.fn(async () => {
            throw new AppError({
              status: 429,
              code: "AUTH_RATE_LIMITED",
              messageKey: "auth.common.rateLimitNotice",
              retryAfterS: 45,
            });
          }),
        },
      ],
    };

    renderWithIntl(
      <AuthForm provider={provider} consentVersion="dpdp-v1.0" onSuccess={vi.fn()} />,
    );

    await user.type(screen.getByLabelText(/^Mobile number$/i), "9876543210");
    await user.type(screen.getByLabelText(/^Last 4 digits/i), "0000");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: /Enter portal/i }));

    const alerts = await screen.findAllByText(/Too many failed attempts\. Please wait 45s/i);
    expect(alerts.length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /45s/i })).toBeDisabled();
  });

  it("calls onSuccess when credentials pass", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    const provider: AuthProvider = {
      ...PhoneLastFourProvider,
      steps: [
        {
          ...PhoneLastFourProvider.steps[0]!,
          submit: vi.fn(async () => ({ done: { userId: "u1", isNewUser: true } })),
        },
      ],
    };

    renderWithIntl(
      <AuthForm provider={provider} consentVersion="dpdp-v1.0" onSuccess={onSuccess} />,
    );

    await user.type(screen.getByLabelText(/^Mobile number$/i), "9876543210");
    await user.type(screen.getByLabelText(/^Last 4 digits/i), "3210");
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: /Enter portal/i }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ userId: "u1", isNewUser: true }));
  });
});
