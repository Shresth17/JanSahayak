import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import en from "@/shared/i18n/en.json";
import { ComplaintScopeGuide } from "./ComplaintScopeGuide";

it("explains the UP notice without requiring a checkbox or blocking the user", async () => {
  render(<NextIntlClientProvider locale="en" messages={en}><ComplaintScopeGuide browserTts={false} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: /see guide/i }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(screen.getByText(/Right to Information/)).toBeInTheDocument();
  expect(screen.getByText(/currently being heard by a court/)).toBeInTheDocument();
  expect(screen.getByText(/Suggestions by themselves/)).toBeInTheDocument();
  expect(screen.getByText(/financial assistance or a job/)).toBeInTheDocument();
  expect(screen.getByText(/available options in their department/)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Call 112" })).toHaveAttribute("href", "tel:112");
  fireEvent.click(screen.getByRole("button", { name: /OK, tell my problem/i }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
