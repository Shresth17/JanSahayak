import * as React from "react";
import { OfficialPortalView } from "@/features/official";

export default async function DepartmentDeskPortalPage({
  params,
}: {
  params: Promise<{ desk: string }>;
}): Promise<React.ReactElement> {
  const { desk } = await params;
  return <OfficialPortalView portalSlug={desk} />;
}
