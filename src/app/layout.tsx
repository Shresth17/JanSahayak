import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import { DEFAULT_LOCALE } from "@/core/config/app.config";
import { getLocaleSpec } from "@/shared/i18n/registry";
import { AppProviders } from "@/shared/providers/AppProviders";
import "./globals.css";

const interFont = localFont({
  src: [
    {
      path: "./fonts/inter-latin-wght-normal.woff2",
      style: "normal",
    },
  ],
  variable: "--font-inter",
  display: "swap",
});

const notoDevanagariFont = localFont({
  src: [
    { path: "./fonts/noto-sans-devanagari-devanagari-400-normal.woff2", weight: "400" },
    { path: "./fonts/noto-sans-devanagari-devanagari-500-normal.woff2", weight: "500" },
    { path: "./fonts/noto-sans-devanagari-devanagari-600-normal.woff2", weight: "600" },
    { path: "./fonts/noto-sans-devanagari-devanagari-700-normal.woff2", weight: "700" },
  ],
  variable: "--font-devanagari",
  display: "swap",
});

export const metadata: Metadata = {
  title: "janSahayak Citizen Portal",
  description: "Voice-first citizen assistance and grievance portal",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/icons/icon-192.svg",
    apple: "/icons/icon-192.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#1d4ed8",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get("js_locale")?.value ?? DEFAULT_LOCALE;
  const spec = getLocaleSpec(cookieLocale);

  return (
    <html
      lang={spec.code}
      dir={spec.dir}
      className={`${interFont.variable} ${notoDevanagariFont.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-dvh bg-canvas text-ink antialiased">
        <AppProviders initialLocale={spec.code}>{children}</AppProviders>
      </body>
    </html>
  );
}
