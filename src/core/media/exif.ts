import type { GeoPoint } from "@/core/api/schemas";

export interface ExtractedExifResult {
  hasExifGps: boolean;
  exifGps?: GeoPoint;
}

/**
 * Lazily loads `exifr` and extracts GPS/timestamp BEFORE image downscaling
 * (since canvas downscaling strips EXIF metadata).
 */
export async function extractExifGpsFromFile(file: Blob): Promise<ExtractedExifResult> {
  try {
    const exifr = await import("exifr");
    const gps = await exifr.gps(file);
    if (
      gps &&
      typeof gps.latitude === "number" &&
      typeof gps.longitude === "number" &&
      Number.isFinite(gps.latitude) &&
      Number.isFinite(gps.longitude)
    ) {
      let capturedAt: string | undefined;
      try {
        const meta = (await exifr.parse(file, ["DateTimeOriginal", "CreateDate"])) as
          | { DateTimeOriginal?: Date; CreateDate?: Date }
          | undefined;
        const dt = meta?.DateTimeOriginal ?? meta?.CreateDate;
        if (dt instanceof Date && !Number.isNaN(dt.getTime())) {
          capturedAt = dt.toISOString();
        }
      } catch {
        // Timestamp optional
      }

      return {
        hasExifGps: true,
        exifGps: {
          lat: gps.latitude,
          lng: gps.longitude,
          ...(capturedAt ? { captured_at: capturedAt } : {}),
        },
      };
    }
  } catch {
    // Missing or unreadable EXIF is expected on screenshots and stripped gallery images
  }

  return { hasExifGps: false };
}
