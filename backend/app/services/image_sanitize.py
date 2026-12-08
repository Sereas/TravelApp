"""Decode and re-encode user-uploaded images so no source metadata survives.

Uploads land in a public storage bucket, and phone photos routinely carry
EXIF GPS coordinates. Every accepted upload is therefore decoded with Pillow,
rotated according to its EXIF orientation, and re-encoded from pixels only:
EXIF, XMP, IPTC and PNG text chunks are never copied to the output.

The accepted format set is exactly what the upload endpoint has always
accepted (JPEG, PNG, WebP) and each format stays in its own family.

This module is CPU-bound and synchronous; call it through
``starlette.concurrency.run_in_threadpool``.
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

# Decoded-pixel ceiling (~50 MP). A 5 MB upload can legitimately expand to a
# lot of pixels; beyond this we refuse rather than allocate gigabytes.
MAX_PIXELS = 50_000_000
# ICC profiles are colour data; keep small ones so wide-gamut photos still look right.
_MAX_ICC_BYTES = 64 * 1024
_JPEG_QUALITY = 88

# Pillow itself raises DecompressionBombError at 2 x MAX_IMAGE_PIXELS.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

_FORMATS: dict[str, tuple[str, str]] = {
    # content type -> (Pillow format name, extension)
    "image/jpeg": ("JPEG", "jpg"),
    "image/png": ("PNG", "png"),
    "image/webp": ("WEBP", "webp"),
}


class ImageRejectedError(ValueError):
    """The upload cannot be decoded as a safe image of the declared type."""


@dataclass(frozen=True)
class SanitizedImage:
    data: bytes
    content_type: str
    ext: str


def sanitize_image(content: bytes, content_type: str) -> SanitizedImage:
    """Return a metadata-free re-encoding of ``content`` or raise ImageRejectedError."""
    spec = _FORMATS.get(content_type)
    if spec is None:
        raise ImageRejectedError(f"Unsupported image type: {content_type}")
    fmt, ext = spec

    try:
        with warnings.catch_warnings():
            # A decompression-bomb warning must be a rejection, not a log line.
            warnings.simplefilter("error", Image.DecompressionBombWarning)

            probe = Image.open(BytesIO(content))
            if probe.format != fmt:
                raise ImageRejectedError("File content does not match the declared image type")
            width, height = probe.size
            if width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise ImageRejectedError("Image dimensions are too large")
            probe.verify()  # structural check; the image must be reopened afterwards

            img = Image.open(BytesIO(content))
            img.load()
            icc = img.info.get("icc_profile")
            img = ImageOps.exif_transpose(img)  # also drops the orientation tag
            out = _encode(img, fmt, icc)
    except ImageRejectedError:
        raise
    except (
        UnidentifiedImageError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        OSError,
        SyntaxError,
        ValueError,
        EOFError,
        MemoryError,
    ) as exc:
        raise ImageRejectedError("File is not a valid image") from exc

    return SanitizedImage(data=out, content_type=content_type, ext=ext)


def _encode(img: Image.Image, fmt: str, icc: bytes | None) -> bytes:
    buf = BytesIO()
    kwargs: dict = {}
    if icc and len(icc) <= _MAX_ICC_BYTES:
        kwargs["icc_profile"] = icc

    if fmt == "JPEG":
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
            kwargs.pop("icc_profile", None)  # profile described the old colour space
        img.save(buf, format="JPEG", quality=_JPEG_QUALITY, optimize=True, **kwargs)
    elif fmt == "PNG":
        img.save(buf, format="PNG", optimize=True, **kwargs)
    else:  # WEBP
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
        img.save(buf, format="WEBP", quality=_JPEG_QUALITY, method=4, **kwargs)
    return buf.getvalue()
