import * as React from "react";
import { OfficialLoginView } from "@/features/official";

export default async function OfficialLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ portal?: string }>;
}): Promise<React.ReactElement> {
  const { portal } = await searchParams;
  return <OfficialLoginView initialPortal={portal} />;
}
