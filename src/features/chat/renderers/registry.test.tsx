import * as React from "react";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { describe, expect, it } from "vitest";
import type { MessagePart } from "@/core/api/schemas";
import enCatalog from "@/shared/i18n/en.json";
import { MessagePartView } from "./index";

describe("MessageRendererRegistry", () => {
  it("falls back gracefully for an unknown message part kind", () => {
    const unknownPart = { kind: "hologram_preview", url: "https://example.com" } as MessagePart;
    render(
      <NextIntlClientProvider locale="en" messages={enCatalog as AbstractIntlMessages}>
        <MessagePartView
          part={unknownPart}
          ctx={{ conversationId: "c1", messageId: "m1", isCitizen: false }}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByText(/Unsupported message item/i)).toBeInTheDocument();
    expect(screen.getByText(/Update the app to view this item/i)).toBeInTheDocument();
  });
});
