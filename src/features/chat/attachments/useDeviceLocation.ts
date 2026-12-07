"use client";

import * as React from "react";
import type { GeoPoint } from "@/core/api/schemas";

export function useDeviceLocation(onCapture: (geo: GeoPoint) => void) {
  const [locating, setLocating] = React.useState(false);
  const [denied, setDenied] = React.useState(false);

  const requestLocation = React.useCallback(() => {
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
  }, [onCapture]);

  const clearDenied = React.useCallback(() => {
    setDenied(false);
  }, []);

  return { locating, denied, requestLocation, clearDenied };
}
