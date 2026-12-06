import type * as React from "react";
import type { LucideIcon } from "lucide-react";
import type { MePatch, MeResponse, PortalConfig } from "@/core/api/schemas";

export interface ProfileSectionProps {
  me: MeResponse;
  config: PortalConfig;
  onUpdateMe: (patch: MePatch) => Promise<void>;
  isSaving: boolean;
  fieldErrors?: Record<string, string>;
}

export interface ProfileSectionSpec {
  id: string;
  titleKey: string;
  icon: LucideIcon;
  order: number;
  Component: React.ComponentType<ProfileSectionProps>;
  guard?: (ctx: { me: MeResponse; config: PortalConfig }) => boolean;
}

const sectionRegistry = new Map<string, ProfileSectionSpec>();

export function registerProfileSection(spec: ProfileSectionSpec): void {
  sectionRegistry.set(spec.id, spec);
}

export function getProfileSections(ctx: {
  me: MeResponse;
  config: PortalConfig;
}): ProfileSectionSpec[] {
  return Array.from(sectionRegistry.values())
    .filter((s) => (s.guard ? s.guard(ctx) : true))
    .sort((a, b) => a.order - b.order);
}
