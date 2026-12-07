"""Media utilities: EXIF GPS extraction, video keyframe sampling, and geospatial distance helpers."""

from __future__ import annotations

import base64
import io
import math
from typing import Any

import cv2
from PIL import ExifTags, Image
from jansahayak.schemas.payload import GeoLocation

_GPS_TAG_ID = next((k for k, v in ExifTags.TAGS.items() if v == "GPSInfo"), None)


def _rational_to_float(val: Any) -> float:
    if isinstance(val, tuple) and len(val) == 2:
        num, den = val
        return float(num) / float(den) if den else 0.0
    return float(val)


def _dms_to_decimal(dms: Any, ref: str) -> float | None:
    try:
        degrees = _rational_to_float(dms[0])
        minutes = _rational_to_float(dms[1])
        seconds = _rational_to_float(dms[2])
        decimal = degrees + (minutes / 60.0) + (seconds / 3600.0)
        if ref.upper() in ("S", "W"):
            decimal = -decimal
        return round(decimal, 7)
    except (TypeError, IndexError, ZeroDivisionError, ValueError):
        return None


def extract_exif_gps(file_path: str | None = None, image_b64: str | None = None) -> GeoLocation | None:
    """Extract GPS lat/lon from an image file or base64-encoded bytes if EXIF GPSInfo exists."""
    img: Image.Image | None = None
    try:
        if image_b64:
            raw = base64.b64decode(image_b64)
            img = Image.open(io.BytesIO(raw))
        elif file_path:
            img = Image.open(file_path)
        else:
            return None

        exif = img.getexif()
        if not exif or _GPS_TAG_ID is None:
            return None

        gps_ifd = exif.get_ifd(_GPS_TAG_ID) if hasattr(exif, "get_ifd") else exif.get(_GPS_TAG_ID)
        if not gps_ifd:
            return None

        gps_named = {ExifTags.GPSTAGS.get(k, k): v for k, v in gps_ifd.items()}
        lat_dms = gps_named.get("GPSLatitude")
        lat_ref = gps_named.get("GPSLatitudeRef", "N")
        lon_dms = gps_named.get("GPSLongitude")
        lon_ref = gps_named.get("GPSLongitudeRef", "E")

        if isinstance(lat_ref, bytes):
            lat_ref = lat_ref.decode("ascii", errors="ignore")
        if isinstance(lon_ref, bytes):
            lon_ref = lon_ref.decode("ascii", errors="ignore")

        if not (lat_dms and lon_dms):
            return None

        lat = _dms_to_decimal(lat_dms, str(lat_ref))
        lon = _dms_to_decimal(lon_dms, str(lon_ref))
        if lat is None or lon is None:
            return None
        return GeoLocation(lat=lat, lon=lon, source="exif")
    except Exception:
        return None
    finally:
        if img is not None:
            img.close()


def extract_video_keyframe_b64(file_path: str) -> str | None:
    """Extract a middle/representative JPEG frame (base64) from a video file using OpenCV."""
    cap = cv2.VideoCapture(file_path)
    try:
        if not cap.isOpened():
            return None
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if total > 2:
            cap.set(cv2.CAP_PROP_POS_FRAMES, total // 2)
        ok, frame = cap.read()
        if not ok or frame is None:
            return None
        ok, encoded = cv2.imencode(".jpg", frame)
        if not ok:
            return None
        return base64.b64encode(encoded.tobytes()).decode("ascii")
    finally:
        cap.release()


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in meters between two WGS84 coordinates."""
    r = 6_371_000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
