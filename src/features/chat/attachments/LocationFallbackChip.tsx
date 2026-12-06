"use client";

import * as React from "react";
import { Check, Loader2, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import type { GeoPoint } from "@/core/api/schemas";
import { Button } from "@/shared/ui/Button";

export function LocationFallbackChip({
  visible,
  deviceGeo,
  onCapture,
}: {
  visible: boolean;
  deviceGeo?: GeoPoint;
  onCapture: (geo: GeoPoint) => void;
}): React.ReactElement | null {
  const t = useTranslations("chat");
  const [locating, setLocating] = React.useState(false);
  const [denied, setDenied] = React.useState(false);

  if (!visible && !deviceGeo) return null;

  if (deviceGeo) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-success/30 bg-success-soft px-3 py-2 text-xs text-success">
        <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {t("locationAttached")}
          {deviceGeo.accuracy_m !== undefined ? ` (±${Math.round(deviceGeo.accuracy_m)}m)` : ""}
        </span>
      </div>
    );
  }

  const requestLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setDenied(true);
      return;
    }
    setLocating(true);
    setDenied(false);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        onCapture({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy_m: pos.coords.accuracy,
          captured_at: new Date(pos.timestamp || Date.now()).toISOString(),
        });
      },
      () => {
        setLocating(false);
        setDenied(true);
      },
      { timeout: 8000, enableHighAccuracy: true, maximumAge: 60_000 },
    );
  };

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
