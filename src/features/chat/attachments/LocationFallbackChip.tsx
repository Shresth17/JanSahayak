"use client";

import * as React from "react";
import { Check, Loader2, MapPin, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { GeoPoint } from "@/core/api/schemas";
import { Button } from "@/shared/ui/Button";
import { useDeviceLocation } from "./useDeviceLocation";

export function LocationTriggerButton({
  locating,
  hasLocation,
  disabled,
  onClick,
}: {
  locating: boolean;
  hasLocation: boolean;
  disabled?: boolean;
  onClick: () => void;
}): React.ReactElement {
  const t = useTranslations("chat");
  const label = hasLocation ? t("removeLocation") : t("addCurrentLocation");

  return (
    <Button
      type="button"
      size="icon"
      variant="outline"
      disabled={disabled || locating}
      aria-pressed={hasLocation}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={
        hasLocation
          ? "border-success/50 bg-success-soft text-success hover:bg-success-soft/80"
          : undefined
      }
    >
      {locating ? (
        <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
      ) : (
        <MapPin
          className={hasLocation ? "h-5 w-5 text-success" : "h-5 w-5 text-primary"}
          aria-hidden="true"
        />
      )}
    </Button>
  );
}

export function LocationFallbackChip({
  visible,
  deviceGeo,
  onCapture,
  onClear,
  locating: externalLocating,
  denied: externalDenied,
  onRequestLocation,
}: {
  visible: boolean;
  deviceGeo?: GeoPoint;
  onCapture: (geo: GeoPoint) => void;
  onClear?: () => void;
  locating?: boolean;
  denied?: boolean;
  onRequestLocation?: () => void;
}): React.ReactElement | null {
  const t = useTranslations("chat");
  const internal = useDeviceLocation(onCapture);
  const locating = externalLocating ?? internal.locating;
  const denied = externalDenied ?? internal.denied;
  const requestLocation = onRequestLocation ?? internal.requestLocation;

  if (!visible && !deviceGeo && !denied) return null;

  if (deviceGeo) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success-soft px-3 py-2 text-xs text-success">
        <div className="flex items-center gap-2">
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {t("locationAttached")}
            {deviceGeo.accuracy_m !== undefined ? ` (±${Math.round(deviceGeo.accuracy_m)}m)` : ""}
          </span>
        </div>
        {onClear ? (
          <button
            type="button"
            onClick={onClear}
            aria-label={t("removeLocation")}
            title={t("removeLocation")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg hover:bg-black/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    );
  }

  if (denied && !visible) {
    return (
      <div className="rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
        {t("locationDenied")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-surface-muted/70 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ink-secondary">{t("locationHelper")}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locating}
          onClick={requestLocation}
          className="shrink-0"
        >
          {locating ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
          )}
          <span>{t("addCurrentLocation")}</span>
        </Button>
      </div>
      {denied ? <p className="text-warning">{t("locationDenied")}</p> : null}
    </div>
  );
}
