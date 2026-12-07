"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import {
  GeoOptionSchema,
  type GeoOption,
  type LocationLevel,
  type PortalConfig,
  type ProfileField,
} from "@/core/api/schemas";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import { Input } from "@/shared/ui/Input";

function useFieldLabel(
  item: { id: string; label?: string | Record<string, string>; labelKey?: string },
  locale: string,
): string {
  const t = useTranslations();
  if (item.label) {
    return resolveLocalizedText(item.label, locale);
  }
  if (item.labelKey) {
    try {
      return t(item.labelKey);
    } catch {
      return item.id;
    }
  }
  return item.id;
}

function ApiLocationSelect({
  level,
  parentValue,
  value,
  onChange,
  disabled,
}: {
  level: LocationLevel;
  parentValue?: string;
  value: string;
  onChange: (nextVal: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  const t = useTranslations("onboarding");
  const locale = usePortalPreferences((s) => s.locale);
  const label = useFieldLabel(level, locale);
  const needsParent = Boolean(level.parentLevelId);
  const canFetch = !needsParent || Boolean(parentValue);

  const { data: options = [], isLoading } = useQuery<GeoOption[]>({
    queryKey: ["geo", level.id, parentValue ?? "root"],
    queryFn: () => {
      const qs = parentValue ? `?parent_id=${encodeURIComponent(parentValue)}` : "";
      return apiFetch(`/api/geo/${encodeURIComponent(level.id)}${qs}`, z.array(GeoOptionSchema));
    },
    enabled: canFetch,
    staleTime: 5 * 60_000,
  });

  const selectId = `loc-level-${level.id}`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={selectId} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <select
        id={selectId}
        value={value}
        disabled={disabled || !canFetch || isLoading}
        onChange={(e) => onChange(e.target.value)}
        className="flex min-h-12 w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <option value="">{t("selectPlaceholder")}</option>
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function TextLocationInput({
  level,
  value,
  onChange,
  disabled,
}: {
  level: LocationLevel;
  value: string;
  onChange: (nextVal: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  const locale = usePortalPreferences((s) => s.locale);
  const label = useFieldLabel(level, locale);
  const inputId = `loc-level-${level.id}`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <Input
        id={inputId}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function ProfileExtraFieldInput({
  field,
  value,
  onChange,
  disabled,
}: {
  field: ProfileField;
  value: string;
  onChange: (nextVal: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  const locale = usePortalPreferences((s) => s.locale);
  const label = useFieldLabel(field, locale);
  const placeholder = field.placeholder ? resolveLocalizedText(field.placeholder, locale) : undefined;
  const inputId = `profile-extra-${field.id}`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <Input
        id={inputId}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function ConfigLocationFields({
  config,
  locationValues,
  extraValues,
  onLocationChange,
  onExtraChange,
  disabled,
}: {
  config: PortalConfig;
  locationValues: Record<string, string>;
  extraValues: Record<string, string>;
  onLocationChange: (next: Record<string, string>) => void;
  onExtraChange: (next: Record<string, string>) => void;
  disabled?: boolean;
}): React.ReactElement {
  const t = useTranslations("onboarding");
  const levels = config.location.levels;
  const fields = config.profileFields;

  const updateLevel = (level: LocationLevel, val: string) => {
    const next = { ...locationValues, [level.id]: val };
    // Clear dependent child levels when parent level changes
    for (const child of levels) {
      if (child.parentLevelId === level.id) {
        delete next[child.id];
      }
    }
    onLocationChange(next);
  };

  return (
    <div className="space-y-4">
      {levels.length > 0 ? (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-ink-secondary">{t("locationSectionTitle")}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {levels.map((level) =>
              level.source === "api" ? (
                <ApiLocationSelect
                  key={level.id}
                  level={level}
                  parentValue={level.parentLevelId ? locationValues[level.parentLevelId] : undefined}
                  value={locationValues[level.id] ?? ""}
                  onChange={(val) => updateLevel(level, val)}
                  disabled={disabled}
                />
              ) : (
                <TextLocationInput
                  key={level.id}
                  level={level}
                  value={locationValues[level.id] ?? ""}
                  onChange={(val) => updateLevel(level, val)}
                  disabled={disabled}
                />
              ),
            )}
          </div>
        </div>
      ) : null}

      {fields.length > 0 ? (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-ink-secondary">{t("extraSectionTitle")}</h3>
          <div className="grid gap-3">
            {fields.map((field) => (
              <ProfileExtraFieldInput
                key={field.id}
                field={field}
                value={extraValues[field.id] ?? ""}
                onChange={(val) => onExtraChange({ ...extraValues, [field.id]: val })}
                disabled={disabled}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
