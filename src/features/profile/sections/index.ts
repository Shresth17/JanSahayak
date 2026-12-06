"use client";

import {
  Accessibility,
  Bell,
  FileText,
  KeyRound,
  MapPin,
  Shield,
  User,
} from "lucide-react";
import { registerProfileSection } from "../registry";
import { AccessibilitySection } from "./AccessibilitySection";
import { DefaultLocationSection } from "./DefaultLocationSection";
import { MyComplaintsSection } from "./MyComplaintsSection";
import { NotificationsSection } from "./NotificationsSection";
import { PersonalInfoSection } from "./PersonalInfoSection";
import { PrivacySection } from "./PrivacySection";
import { SessionsSection } from "./SessionsSection";

let sectionsRegistered = false;

export function ensureDefaultProfileSectionsRegistered(): void {
  if (sectionsRegistered) return;
  sectionsRegistered = true;

  registerProfileSection({
    id: "personal",
    titleKey: "profile.sections.personal",
    icon: User,
    order: 10,
    Component: PersonalInfoSection,
  });

  registerProfileSection({
    id: "accessibility",
    titleKey: "profile.sections.accessibility",
    icon: Accessibility,
    order: 20,
    Component: AccessibilitySection,
  });

  registerProfileSection({
    id: "location",
    titleKey: "profile.sections.location",
    icon: MapPin,
    order: 30,
    Component: DefaultLocationSection,
    guard: ({ config }) =>
      config.location.levels.length > 0 || config.profileFields.length > 0,
  });

  registerProfileSection({
    id: "notifications",
    titleKey: "profile.sections.notifications",
    icon: Bell,
    order: 40,
    Component: NotificationsSection,
  });

  registerProfileSection({
    id: "complaints",
    titleKey: "profile.sections.complaints",
    icon: FileText,
    order: 50,
    Component: MyComplaintsSection,
  });

  registerProfileSection({
    id: "privacy",
    titleKey: "profile.sections.privacy",
    icon: Shield,
    order: 60,
    Component: PrivacySection,
  });

  registerProfileSection({
    id: "sessions",
    titleKey: "profile.sections.sessions",
    icon: KeyRound,
    order: 70,
    Component: SessionsSection,
  });
}
