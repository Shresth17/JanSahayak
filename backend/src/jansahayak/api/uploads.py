"""Validate and normalize attachments before writing to the upload store."""
import base64
import hashlib
import io
import uuid

from fastapi import HTTPException
from PIL import Image, ImageOps
from jansahayak.media import extract_exif_gps

LIMIT = 16 * 1024 * 1024


def normalize(data, mime, kind):
    if len(data) > LIMIT:
        raise HTTPException(413, "Attachment exceeds 16 MiB")
    mime = (mime or "").split(";")[0].lower()
    invalid = HTTPException(415, "Unsupported or mismatched attachment format")
    if not data:
        raise invalid
    if kind == "photo":
        try:
            with Image.open(io.BytesIO(data)) as image:
                fmt = image.format
                if fmt not in {"JPEG", "PNG", "WEBP", "GIF", "BMP"} or Image.MIME.get(fmt) != mime or image.width * image.height > 24_000_000:
                    raise invalid
                location = extract_exif_gps(image_b64=base64.b64encode(data).decode())
                output = io.BytesIO()
                pixels = ImageOps.exif_transpose(image).convert("RGB")
                pixels.info.clear()
                pixels.save(output, "JPEG", quality=88)
                return output.getvalue(), ".jpg", location
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            raise invalid from exc
    signatures = {
        "audio/wav": (".wav", data.startswith(b"RIFF") and data[8:12] == b"WAVE"),
        "audio/webm": (".webm", data.startswith(b"\x1a\x45\xdf\xa3")),
        "audio/ogg": (".ogg", data.startswith(b"OggS")),
        "audio/mpeg": (".mp3", data.startswith(b"ID3") or data[:2] in (b"\xff\xfb",b"\xff\xf3",b"\xff\xf2")),
        "audio/mp4": (".m4a", data[4:8] == b"ftyp"),
        "video/mp4": (".mp4", data[4:8] == b"ftyp"),
        "video/quicktime": (".mov", data[4:8] == b"ftyp"),
        "video/webm": (".webm", data.startswith(b"\x1a\x45\xdf\xa3")),
        "application/pdf": (".pdf", data.startswith(b"%PDF-")),
    }
    if kind == "document" and mime in {"text/plain","text/csv","application/json","text/markdown"}:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise invalid from exc
        if any(ord(c) < 32 and c not in "\r\n\t" for c in text):
            raise invalid
        if mime == "application/json":
            import json
            try:
                json.loads(text)
            except ValueError as exc:
                raise invalid from exc
        return data, ".txt", None
    mime = {"audio/x-wav": "audio/wav", "audio/wave": "audio/wav"}.get(mime, mime)
    ext, valid = signatures.get(mime, ("", False))
    if not valid or (kind != "document" and not mime.startswith(kind + "/")) or (kind == "document" and mime != "application/pdf"):
        raise invalid
    return data, ext, None


def save_upload(directory, bucket, upload, kind):
    data, ext, location = normalize(upload.file.read(LIMIT + 1), upload.content_type, kind)
    folder = directory / hashlib.sha256(bucket.encode()).hexdigest()[:32]
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (uuid.uuid4().hex + ext)
    path.write_bytes(data)
    return path, location


def validate_json_media(payload):
    if len(payload.vision) > 8:
        raise HTTPException(413, "Up to eight attachments per report")
    for item in ([payload.audio] if payload.audio else []) + list(payload.vision):
        if item.file_path:
            raise HTTPException(415, "Send attachment bytes or use multipart upload")
        is_audio = item is payload.audio
        content = (item.audio_b64 if is_audio else item.image_b64) or ""
        if len(content) > ((LIMIT + 2) // 3) * 4:
            raise HTTPException(413, "Attachment exceeds 16 MiB")
        try:
            raw = base64.b64decode(content, validate=True)
        except ValueError as exc:
            raise HTTPException(415, "Invalid attachment encoding") from exc
        mime = item.mime_type or ("image/jpeg" if not is_audio else "audio/wav")
        data, _, loc = normalize(raw, mime, "audio" if is_audio else item.media_type)
        if not is_audio:
            item.image_b64 = base64.b64encode(data).decode()
            item.exif_location = loc
            if item.media_type == "photo":
                item.mime_type = "image/jpeg"
