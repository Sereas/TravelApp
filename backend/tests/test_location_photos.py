"""Tests for location photo upload/delete endpoints."""

from io import BytesIO
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app

TEST_USER_ID = "11111111-2222-3333-4444-555555555555"
TRIP_ID = str(uuid4())
LOCATION_ID = str(uuid4())


def _make_mock_supabase(*, has_location=True, user_image_url=None):
    """Build a mock supabase with storage support."""
    mock = MagicMock()

    # verify_resource_chain RPC
    def rpc_handler(name, params):
        if name in ("verify_member_access", "verify_resource_chain"):
            result = MagicMock()
            result.execute.return_value = MagicMock(data="owner")
            return result
        result = MagicMock()
        result.execute.return_value = MagicMock(data=[])
        return result

    mock.rpc = rpc_handler

    # Table routing
    location_row = {
        "location_id": LOCATION_ID,
        "trip_id": TRIP_ID,
        "name": "Test Location",
        "address": "123 Street",
        "google_link": None,
        "google_place_id": None,
        "google_source_type": None,
        "added_by_email": "test@example.com",
        "note": None,
        "added_by_user_id": TEST_USER_ID,
        "city": "Paris",
        "working_hours": None,
        "requires_booking": None,
        "category": "Museum",
        "latitude": None,
        "longitude": None,
        "user_image_url": user_image_url,
    }

    def table_handler(name):
        table_mock = MagicMock()
        if name == "locations":
            select_chain = MagicMock()
            select_chain.eq.return_value = select_chain
            if has_location:
                select_chain.execute.return_value = MagicMock(data=[location_row])
            else:
                select_chain.execute.return_value = MagicMock(data=[])
            table_mock.select.return_value = select_chain

            update_chain = MagicMock()
            update_chain.eq.return_value = update_chain
            update_chain.execute.return_value = MagicMock(data=[location_row])
            table_mock.update.return_value = update_chain
        elif name == "place_photos":
            select_chain = MagicMock()
            select_chain.eq.return_value = select_chain
            select_chain.in_.return_value = select_chain
            select_chain.execute.return_value = MagicMock(data=[])
            table_mock.select.return_value = select_chain
        return table_mock

    mock.table = table_handler

    # Storage mock
    bucket_mock = MagicMock()
    bucket_mock.get_public_url.return_value = "https://storage.example.com/user-photos/test.jpg"
    mock.storage.from_.return_value = bucket_mock

    return mock


@pytest.fixture
def client():
    return TestClient(app)


@pytest.fixture
def auth_override():
    async def override():
        return UUID(TEST_USER_ID)

    app.dependency_overrides[get_current_user_id] = override
    yield
    app.dependency_overrides.pop(get_current_user_id, None)


def _make_test_image(content_type="image/jpeg", size=1024):
    """Create a small, genuinely decodable test image file."""
    buf = BytesIO()
    Image.new("RGB", (16, 16), (200, 100, 50)).save(buf, format="JPEG")
    return BytesIO(buf.getvalue())


def _jpeg_with_gps_bytes() -> bytes:
    exif = Image.Exif()
    exif[0x010F] = "SecretCam"
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (48.0, 51.0, 30.0)
    buf = BytesIO()
    Image.new("RGB", (16, 16), (1, 2, 3)).save(buf, format="JPEG", exif=exif)
    return buf.getvalue()


class TestUploadPhoto:
    def test_upload_succeeds(self, client, auth_override):
        mock_sb = _make_mock_supabase()
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
                files={"file": ("photo.jpg", _make_test_image(), "image/jpeg")},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["id"] == LOCATION_ID
            assert data["user_image_url"] == "https://storage.example.com/user-photos/test.jpg"
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_upload_rejects_invalid_type(self, client, auth_override):
        mock_sb = _make_mock_supabase()
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
                files={"file": ("doc.pdf", BytesIO(b"fake pdf"), "application/pdf")},
            )
            assert resp.status_code == 422
            assert "Invalid image type" in resp.json()["detail"]
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_upload_rejects_oversized_file(self, client, auth_override):
        mock_sb = _make_mock_supabase()
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            big_file = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * (6 * 1024 * 1024))
            resp = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
                files={"file": ("big.jpg", big_file, "image/jpeg")},
            )
            assert resp.status_code == 413
            assert "too large" in resp.json()["detail"].lower()
            assert mock_sb.storage.mock_calls == []
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_upload_404_wrong_trip(self, client, auth_override):
        mock_sb = _make_mock_supabase(has_location=False)
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
                files={"file": ("photo.jpg", _make_test_image(), "image/jpeg")},
            )
            assert resp.status_code == 404
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)


class TestDeletePhoto:
    def test_delete_clears_user_image(self, client, auth_override):
        mock_sb = _make_mock_supabase(
            user_image_url="https://storage.example.com/user-photos/old.jpg"
        )
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.delete(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
            )
            assert resp.status_code == 204
            # Verify storage.remove was called exactly once with the derived path
            bucket = mock_sb.storage.from_.return_value
            assert bucket.remove.call_count == 1
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_delete_404_no_override(self, client, auth_override):
        mock_sb = _make_mock_supabase(user_image_url=None)
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.delete(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
            )
            assert resp.status_code == 404
            assert "No user photo" in resp.json()["detail"]
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_delete_404_location_not_found(self, client, auth_override):
        mock_sb = _make_mock_supabase(has_location=False)
        app.dependency_overrides[get_supabase_client] = lambda: mock_sb

        try:
            resp = client.delete(
                f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo",
            )
            assert resp.status_code == 404
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)


# ---------------------------------------------------------------------------
# H5 / R1: validate before mutating storage; unique paths; metadata stripped
# ---------------------------------------------------------------------------

PHOTO_URL = f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}/photo"
_MB = 1024 * 1024


def _public_url_for(path: str) -> str:
    return f"https://storage.example.com/storage/v1/object/public/user-photos/{path}"


def _supabase_with_storage(user_image_url=None):
    sb = _make_mock_supabase(user_image_url=user_image_url)
    bucket = sb.storage.from_.return_value
    bucket.get_public_url.side_effect = _public_url_for
    return sb, bucket


class TestUploadValidatesBeforeStorage:
    def _post(self, client, sb, file_tuple, **kw):
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            return client.post(PHOTO_URL, files={"file": file_tuple}, **kw)
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_oversize_by_declared_content_length_makes_no_storage_calls(
        self, client, auth_override
    ):
        sb, _ = _supabase_with_storage()
        big = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * (5 * _MB + 200 * 1024))
        resp = self._post(client, sb, ("big.jpg", big, "image/jpeg"))
        assert resp.status_code == 413
        assert sb.storage.mock_calls == []
        # Refused before the handler (and therefore any DB work) even ran.
        assert resp.json()["detail"].startswith("File too large")

    def test_oversize_header_is_refused_before_handler_runs(
        self, client, auth_override, monkeypatch
    ):
        from backend.app.routers import trip_locations

        chain = MagicMock()
        monkeypatch.setattr(trip_locations, "_ensure_resource_chain", chain)
        sb, _ = _supabase_with_storage()
        big = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * (5 * _MB + 200 * 1024))
        resp = self._post(client, sb, ("big.jpg", big, "image/jpeg"))
        assert resp.status_code == 413
        chain.assert_not_called()

    def test_oversize_by_body_makes_no_storage_calls(self, client, auth_override):
        sb, _ = _supabase_with_storage()
        # Just over the file limit but under the request-envelope allowance.
        big = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * (5 * _MB - 3))
        resp = self._post(client, sb, ("big.jpg", big, "image/jpeg"))
        assert resp.status_code == 413
        assert sb.storage.mock_calls == []

    def test_file_exactly_at_limit_is_not_rejected_as_too_large(self, client, auth_override):
        sb, _ = _supabase_with_storage()
        at_limit = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * (5 * _MB - 4))
        resp = self._post(client, sb, ("ok.jpg", at_limit, "image/jpeg"))
        # Not a valid image, so 422 - but crucially not 413.
        assert resp.status_code == 422
        assert sb.storage.mock_calls == []

    @pytest.mark.parametrize(
        "crop",
        [
            "not json",
            '{"x": 1}',
            '{"x": -1, "y": 0, "width": 5, "height": 5}',
            '{"x": 0, "y": 0, "width": 0, "height": 5}',
        ],
    )
    def test_invalid_crop_makes_no_storage_calls(self, client, auth_override, crop):
        sb, _ = _supabase_with_storage()
        resp = self._post(
            client, sb, ("p.jpg", _make_test_image(), "image/jpeg"), data={"crop_data": crop}
        )
        assert resp.status_code == 422
        assert sb.storage.mock_calls == []

    def test_undecodable_file_with_valid_magic_is_422_and_no_storage(self, client, auth_override):
        sb, _ = _supabase_with_storage()
        junk = BytesIO(b"\xff\xd8\xff\xe0" + b"\x00" * 512)
        resp = self._post(client, sb, ("p.jpg", junk, "image/jpeg"))
        assert resp.status_code == 422
        assert sb.storage.mock_calls == []

    def test_invalid_type_is_rejected_before_any_db_or_storage_work(self, client, auth_override):
        sb, _ = _supabase_with_storage()
        resp = self._post(client, sb, ("a.gif", BytesIO(b"GIF89a"), "image/gif"))
        assert resp.status_code == 422
        assert sb.storage.mock_calls == []


class TestUploadSanitizesAndOrdersStorageCalls:
    def _upload(self, client, sb, payload: bytes):
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            return client.post(PHOTO_URL, files={"file": ("p.jpg", BytesIO(payload), "image/jpeg")})
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_exif_gps_is_stripped_from_stored_bytes(self, client, auth_override):
        sb, bucket = _supabase_with_storage()
        original = _jpeg_with_gps_bytes()
        assert Image.open(BytesIO(original)).getexif().get_ifd(0x8825)  # fixture has GPS

        resp = self._upload(client, sb, original)
        assert resp.status_code == 200
        stored = bucket.upload.call_args.args[1]
        stored_img = Image.open(BytesIO(stored))
        assert stored_img.format == "JPEG"
        assert len(stored_img.getexif()) == 0
        assert b"SecretCam" not in stored

    def test_upload_goes_to_new_unique_path_and_url_matches(self, client, auth_override):
        sb, bucket = _supabase_with_storage()
        r1 = self._upload(client, sb, _jpeg_with_gps_bytes())
        r2 = self._upload(client, sb, _jpeg_with_gps_bytes())
        p1, p2 = (c.args[0] for c in bucket.upload.call_args_list)
        assert p1 != p2
        for p in (p1, p2):
            assert p.startswith(f"{TRIP_ID}/{LOCATION_ID}/")
            assert p.endswith(".jpg")
        assert r1.json()["user_image_url"] == _public_url_for(p1)
        assert "?v=" not in r2.json()["user_image_url"]

    def test_new_object_uploaded_before_old_removed(self, client, auth_override):
        old_path = f"{TRIP_ID}/{LOCATION_ID}/oldobject.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(old_path) + "?v=123")
        resp = self._upload(client, sb, _jpeg_with_gps_bytes())
        assert resp.status_code == 200
        names = [c[0] for c in bucket.mock_calls if c[0] in ("upload", "remove")]
        assert names == ["upload", "remove"]
        assert bucket.remove.call_args.args[0] == [old_path]

    def test_legacy_previous_object_is_removed_too(self, client, auth_override):
        old_path = f"{TRIP_ID}/{LOCATION_ID}.png"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(old_path) + "?v=9")
        self._upload(client, sb, _jpeg_with_gps_bytes())
        assert bucket.remove.call_args.args[0] == [old_path]

    def test_foreign_previous_url_is_never_removed(self, client, auth_override):
        other = f"{uuid4()}/{uuid4()}/x.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(other))
        self._upload(client, sb, _jpeg_with_gps_bytes())
        bucket.remove.assert_not_called()

    def test_db_failure_removes_new_object_and_keeps_old(self, client, auth_override):
        old_path = f"{TRIP_ID}/{LOCATION_ID}/oldobject.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(old_path))
        original_table = sb.table

        def table_handler(name):
            t = original_table(name)
            if name == "locations":
                t.update.return_value.execute.side_effect = RuntimeError("db down")
            return t

        sb.table = table_handler
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            resp = TestClient(app, raise_server_exceptions=False).post(
                PHOTO_URL,
                files={"file": ("p.jpg", BytesIO(_jpeg_with_gps_bytes()), "image/jpeg")},
            )
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)
        assert resp.status_code == 500
        uploaded = bucket.upload.call_args.args[0]
        removed = [c.args[0] for c in bucket.remove.call_args_list]
        assert removed == [[uploaded]]  # only the NEW object was removed
        assert [old_path] not in removed

    def test_upload_failure_leaves_old_image_untouched(self, client, auth_override):
        old_path = f"{TRIP_ID}/{LOCATION_ID}/oldobject.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(old_path))
        bucket.upload.side_effect = RuntimeError("storage down")
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            resp = TestClient(app, raise_server_exceptions=False).post(
                PHOTO_URL,
                files={"file": ("p.jpg", BytesIO(_jpeg_with_gps_bytes()), "image/jpeg")},
            )
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)
        assert resp.status_code == 500
        bucket.remove.assert_not_called()


class TestDeleteStorageCalls:
    def test_delete_photo_uses_single_remove_with_derived_path(self, client, auth_override):
        path = f"{TRIP_ID}/{LOCATION_ID}/abc.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(path))
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            resp = client.delete(PHOTO_URL)
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)
        assert resp.status_code == 204
        assert bucket.remove.call_count == 1
        assert bucket.remove.call_args.args[0] == [path]
        assert len(sb.storage.from_.call_args_list) == 1

    def test_delete_photo_with_unparseable_url_falls_back_in_one_call(self, client, auth_override):
        sb, bucket = _supabase_with_storage(user_image_url="https://elsewhere.example/x.jpg")
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            resp = client.delete(PHOTO_URL)
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)
        assert resp.status_code == 204
        assert bucket.remove.call_count == 1
        assert len(bucket.remove.call_args.args[0]) == 3

    def test_delete_photo_storage_error_is_swallowed(self, client, auth_override):
        path = f"{TRIP_ID}/{LOCATION_ID}/abc.jpg"
        sb, bucket = _supabase_with_storage(user_image_url=_public_url_for(path))
        bucket.remove.side_effect = RuntimeError("storage down")
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            resp = client.delete(PHOTO_URL)
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)
        assert resp.status_code == 204


class TestLocationDeleteCleansStorage:
    def _delete(self, client, sb):
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            return client.delete(f"/api/v1/trips/{TRIP_ID}/locations/{LOCATION_ID}")
        finally:
            app.dependency_overrides.pop(get_supabase_client, None)

    def test_one_list_and_one_remove_after_db_delete(self, client, auth_override):
        sb, bucket = _supabase_with_storage()
        bucket.list.return_value = [{"name": "a.jpg"}, {"name": "b.png"}]
        resp = self._delete(client, sb)
        assert resp.status_code == 204
        assert bucket.list.call_count == 1
        assert bucket.list.call_args.args[0] == f"{TRIP_ID}/{LOCATION_ID}"
        assert bucket.remove.call_count == 1
        removed = bucket.remove.call_args.args[0]
        assert f"{TRIP_ID}/{LOCATION_ID}/a.jpg" in removed
        assert f"{TRIP_ID}/{LOCATION_ID}/b.png" in removed
        assert f"{TRIP_ID}/{LOCATION_ID}.jpg" in removed  # legacy name

    def test_storage_failure_does_not_fail_the_delete(self, client, auth_override):
        sb, bucket = _supabase_with_storage()
        bucket.list.side_effect = RuntimeError("storage down")
        assert self._delete(client, sb).status_code == 204

    def test_no_storage_cleanup_when_db_delete_fails(self, client, auth_override):
        sb, bucket = _supabase_with_storage()
        sb.rpc = lambda name, params: (
            MagicMock(execute=MagicMock(return_value=MagicMock(data="owner")))
            if name in ("verify_member_access", "verify_resource_chain")
            else MagicMock(execute=MagicMock(side_effect=Exception("LOCATION_NOT_FOUND")))
        )
        resp = self._delete(client, sb)
        assert resp.status_code == 404
        bucket.list.assert_not_called()
        bucket.remove.assert_not_called()
