"""Tests for Node 1 privacy utilities and Pillow EXIF GPS extraction."""

from __future__ import annotations

import base64
import io

from fractions import Fraction
from PIL import Image

from jansahayak.media import extract_exif_gps, haversine_meters
from jansahayak.privacy import compute_citizen_hash, detect_language, mask_pii


def test_hmac_citizen_hash_deterministic() -> None:
    h1 = compute_citizen_hash(" +919876543210 ", "secret-key")
    h2 = compute_citizen_hash("+919876543210", "secret-key")
    h3 = compute_citizen_hash("+919876543211", "secret-key")
    assert h1 == h2
    assert h1 != h3
    assert len(h1) == 64


def test_mask_pii_redacts_sensitive_fields() -> None:
    text = "My name is Rahul Sharma, phone +91 9876543210, Aadhaar 1234 5678 9012, email rahul@example.com, UPI rahul@oksbi"
    masked, count = mask_pii(text)
    assert "9876543210" not in masked
    assert "1234 5678 9012" not in masked
    assert "rahul@example.com" not in masked
    assert "rahul@oksbi" not in masked
    assert "Rahul Sharma" not in masked
    assert count >= 5


def test_detect_language_hindi_and_english() -> None:
    assert detect_language("सड़क पर पानी भरा है") == "hi"
    assert detect_language("Broken streetlight near MG Road") == "en"


def test_exif_gps_extraction_from_jpeg_bytes() -> None:
    img = Image.new("RGB", (16, 16), color=(100, 150, 200))
    exif = Image.Exif()
    # Tag 34853 is GPSInfo IFD
    exif[34853] = {
        1: "N",
        2: (Fraction(28, 1), Fraction(36, 1), Fraction(50, 1)),  # 28.6138889
        3: "E",
        4: (Fraction(77, 1), Fraction(12, 1), Fraction(32, 1)),  # 77.2088889
    }
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    loc = extract_exif_gps(image_b64=b64)
    assert loc is not None
    assert loc.source == "exif"
    assert abs(loc.lat - 28.6138889) < 0.001
    assert abs(loc.lon - 77.2088889) < 0.001


def test_haversine_distance() -> None:
    d = haversine_meters(28.6139, 77.2090, 28.6148, 77.2090)
    assert 90.0 < d < 110.0
