"""Unit tests for services/image_sanitize.py (H5/R1: strip metadata, bound decode)."""

from io import BytesIO

import pytest
from PIL import Image

from backend.app.services.image_sanitize import (
    ImageRejectedError,
    sanitize_image,
)

# EXIF with GPS IFD (tag 0x8825) + a Make tag
_GPS_LAT = (48.0, 51.0, 30.0)


def _jpeg_with_gps(size=(40, 30), orientation: int | None = None) -> bytes:
    img = Image.new("RGB", size, (200, 30, 30))
    exif = Image.Exif()
    exif[0x010F] = "SecretCam"  # Make
    if orientation:
        exif[0x0112] = orientation
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = _GPS_LAT
    gps[3] = "E"
    gps[4] = (2.0, 17.0, 40.0)
    buf = BytesIO()
    img.save(buf, format="JPEG", exif=exif)
    return buf.getvalue()


def _png(mode="RGBA", size=(20, 20)) -> bytes:
    buf = BytesIO()
    Image.new(mode, size, (10, 20, 30, 128) if mode == "RGBA" else (10, 20, 30)).save(
        buf, format="PNG"
    )
    return buf.getvalue()


def _webp(size=(20, 20)) -> bytes:
    buf = BytesIO()
    Image.new("RGB", size, (1, 2, 3)).save(buf, format="WEBP")
    return buf.getvalue()


def test_fixture_really_has_gps():
    original = Image.open(BytesIO(_jpeg_with_gps()))
    assert original.getexif().get_ifd(0x8825)  # sanity: the test input carries GPS


def test_jpeg_exif_gps_is_stripped_and_stays_jpeg():
    out = sanitize_image(_jpeg_with_gps(), "image/jpeg")
    assert out.content_type == "image/jpeg"
    assert out.ext == "jpg"
    img = Image.open(BytesIO(out.data))
    assert img.format == "JPEG"
    assert len(img.getexif()) == 0
    assert not img.getexif().get_ifd(0x8825)
    assert b"SecretCam" not in out.data
    assert "exif" not in img.info


def test_exif_orientation_is_applied_before_stripping():
    # Orientation 6 = rotate 90 CW on display: a 40x30 raw image displays as 30x40.
    out = sanitize_image(_jpeg_with_gps(size=(40, 30), orientation=6), "image/jpeg")
    assert Image.open(BytesIO(out.data)).size == (30, 40)


def test_png_stays_png_and_keeps_alpha():
    out = sanitize_image(_png("RGBA"), "image/png")
    img = Image.open(BytesIO(out.data))
    assert (img.format, out.ext, out.content_type) == ("PNG", "png", "image/png")
    assert img.mode == "RGBA"


def test_webp_stays_webp():
    out = sanitize_image(_webp(), "image/webp")
    assert Image.open(BytesIO(out.data)).format == "WEBP"
    assert (out.ext, out.content_type) == ("webp", "image/webp")


def test_cmyk_jpeg_is_converted_to_rgb():
    buf = BytesIO()
    Image.new("CMYK", (10, 10), (0, 0, 0, 0)).save(buf, format="JPEG")
    out = sanitize_image(buf.getvalue(), "image/jpeg")
    assert Image.open(BytesIO(out.data)).mode == "RGB"


def test_truncated_image_rejected():
    with pytest.raises(ImageRejectedError):
        sanitize_image(_jpeg_with_gps()[:60], "image/jpeg")


def test_garbage_with_valid_magic_rejected():
    with pytest.raises(ImageRejectedError):
        sanitize_image(b"\xff\xd8\xff\xe0" + b"\x00" * 1020, "image/jpeg")


def test_declared_type_must_match_decoded_format():
    with pytest.raises(ImageRejectedError):
        sanitize_image(_png(), "image/jpeg")


def test_pixel_bomb_rejected(monkeypatch):
    from backend.app.services import image_sanitize

    monkeypatch.setattr(image_sanitize, "MAX_PIXELS", 100)
    with pytest.raises(ImageRejectedError):
        sanitize_image(_png("RGB", size=(20, 20)), "image/png")


def test_unsupported_content_type_rejected():
    with pytest.raises(ImageRejectedError):
        sanitize_image(_png(), "image/gif")
