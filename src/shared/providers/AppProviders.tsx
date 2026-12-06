"use client";

import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { getLocaleSpec, getMessagesWithFallback } from "@/shared/i18n/registry";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";

export function AppProviders({
  initialLocale,
  children,
}: {
  initialLocale: string;
  children: React.ReactNode;
}): React.ReactElement {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  const locale = usePortalPreferences((s) => s.locale);
  const hydrateFromDom = usePortalPreferences((s) => s.hydrateFromDom);

  React.useEffect(() => {
    hydrateFromDom(initialLocale);
  }, [hydrateFromDom, initialLocale]);

  const activeLocale = getLocaleSpec(locale || initialLocale).code;
  const messages = React.useMemo(
    () => getMessagesWithFallback(activeLocale) as AbstractIntlMessages,
    [activeLocale],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={activeLocale}
        messages={messages}
        timeZone="Asia/Kolkata"
      >
        {children}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}
