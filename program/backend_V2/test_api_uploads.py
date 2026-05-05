"""
test_api_uploads.py
===================

Unit and integration tests for the upload-related features of the SEGP-G7
Facial Recognition System backend.

Covered features
----------------
    * Image upload + recognition  (POST /recognize_frame)
    * Video upload                (POST /review/upload)
    * Person folder upload        (POST /people/import_folder)
    * Add / remove a person       (POST /people/{name}, DELETE /people/{name})
    * List people                 (GET  /people)
    * System info & health        (GET  /info, GET /health)
    * Internal upload helpers     (_is_image_file, _unique_folder_name,
                                   _sanitize_person_name, _fmt_time)

Strategy
--------
The real api.py creates a FaceSystem at import time, which would load the
InsightFace model and grab a GPU.  To keep the tests fast and independent
of the model, the entire `face_system` module is replaced with a mock
*before* api.py is imported.  Endpoints that depend on the model are
exercised via FastAPI's TestClient and assert on the JSON returned.

Place this file inside program/backend_V2/ (next to api.py) and run with:

    pip install pytest httpx
    pytest test_api_uploads.py -v
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

import cv2
import numpy as np
import pytest


# ── Stub face_system before importing api ───────────────────────────────────
# api.py runs `system = FaceSystem(...)` at module import.  We replace the
# whole face_system module with a mock so no real model is ever loaded.

_fake_system = MagicMock()
_fake_system.gallery.list_people.return_value = []
_fake_system.gallery.add_person.return_value = ""
_fake_system.gallery.remove_person.return_value = True
_fake_system.gallery.names = []
_fake_system.process_video_frame.return_value = []
_fake_system.get_results.return_value = []

_fake_face_system_mod = MagicMock()
_fake_face_system_mod.FaceSystem = MagicMock(return_value=_fake_system)
sys.modules["face_system"] = _fake_face_system_mod

import api  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


# ── Helpers for building fake upload payloads ───────────────────────────────

def make_jpeg_bytes(width: int = 160, height: int = 160) -> bytes:
    img = np.full((height, width, 3), 128, dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok, "failed to encode test JPEG"
    return buf.tobytes()


def make_png_bytes(width: int = 160, height: int = 160) -> bytes:
    img = np.full((height, width, 3), 200, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok, "failed to encode test PNG"
    return buf.tobytes()


def make_fake_video_bytes(num_bytes: int = 1024) -> bytes:
    """Bytes that look superficially like an MP4 — accepted by /review/upload
    based on its extension; deeper validation only happens at /review/start."""
    return b"\x00\x00\x00\x18ftypisom" + b"\x00" * num_bytes


# ── Fixtures ────────────────────────────────────────────────────────────────

@pytest.fixture
def client(tmp_path, monkeypatch):
    """A TestClient for the FastAPI app, with all filesystem paths
    redirected to a clean tmp_path so tests can't touch the real database."""
    db = tmp_path / "database"
    db.mkdir()
    tmp_review = tmp_path / "tmp_reviews"
    tmp_review.mkdir()

    monkeypatch.setattr(api, "DB_PATH", db)
    monkeypatch.setattr(api, "TMP_REVIEW_DIR", tmp_review)

    return TestClient(api.app)


@pytest.fixture(autouse=True)
def reset_face_system():
    """Reset the mock face system before every test."""
    api.system.gallery.list_people = MagicMock(return_value=[])
    api.system.gallery.add_person = MagicMock(return_value="")
    api.system.gallery.remove_person = MagicMock(return_value=True)
    api.system.gallery.reload = MagicMock()
    api.system.gallery.names = []
    api.system.process_video_frame = MagicMock(return_value=[])
    yield


# ── Tests: system endpoints ─────────────────────────────────────────────────

class TestSystemEndpoints:
    """Sanity checks for /health and /info."""

    def test_health_returns_ok(self, client):
        r = client.get("/health")
        assert r.status_code == 200
        assert r.json()["ok"] is True

    def test_info_returns_metadata_blocks(self, client):
        r = client.get("/info")
        assert r.status_code == 200
        data = r.json()
        for key in ("runtime", "versions", "models", "database"):
            assert key in data, f"/info response is missing '{key}'"

    def test_info_reports_empty_database(self, client):
        r = client.get("/info")
        assert r.json()["database"]["identities"] == 0
        assert r.json()["database"]["images"] == 0


# ── Tests: image upload ─────────────────────────────────────────────────────

class TestImageUpload:
    """POST /recognize_frame — uploading an image and getting face matches."""

    def test_jpeg_with_one_face_returns_correct_match(self, client):
        api.system.process_video_frame.return_value = [
            (np.array([10, 20, 100, 120]), "Alice", 0.95),
        ]

        files = {"file": ("alice.jpg", make_jpeg_bytes(), "image/jpeg")}
        r = client.post("/recognize_frame", files=files)

        assert r.status_code == 200
        data = r.json()
        assert data["num_faces"] == 1
        face = data["faces"][0]
        assert face["name"] == "Alice"
        assert face["confidence"] == pytest.approx(0.95)
        assert face["box"] == [10, 20, 100, 120]

    def test_png_format_is_accepted(self, client):
        files = {"file": ("photo.png", make_png_bytes(), "image/png")}
        r = client.post("/recognize_frame", files=files)
        assert r.status_code == 200
        assert r.json()["num_faces"] == 0

    def test_corrupt_image_returns_400(self, client):
        files = {"file": ("junk.jpg", b"this is not a valid image", "image/jpeg")}
        r = client.post("/recognize_frame", files=files)
        assert r.status_code == 400

    def test_unknown_face_is_returned_with_unknown_label(self, client):
        api.system.process_video_frame.return_value = [
            (np.array([0, 0, 50, 50]), "Unknown", 0.18),
        ]
        files = {"file": ("stranger.jpg", make_jpeg_bytes(), "image/jpeg")}
        r = client.post("/recognize_frame", files=files)
        assert r.json()["faces"][0]["name"] == "Unknown"

    def test_multiple_faces_returned_in_order(self, client):
        api.system.process_video_frame.return_value = [
            (np.array([0, 0, 50, 50]),     "Alice",   0.91),
            (np.array([60, 0, 110, 50]),   "Bob",     0.87),
            (np.array([120, 0, 170, 50]),  "Unknown", 0.22),
        ]
        files = {"file": ("group.jpg", make_jpeg_bytes(), "image/jpeg")}
        r = client.post("/recognize_frame", files=files)

        assert r.json()["num_faces"] == 3
        names = [f["name"] for f in r.json()["faces"]]
        assert names == ["Alice", "Bob", "Unknown"]


# ── Tests: video upload ─────────────────────────────────────────────────────

class TestVideoUpload:
    """POST /review/upload — uploading recorded footage for review."""

    @pytest.mark.parametrize("ext", ["mp4", "mov", "webm", "mkv", "avi", "m4v"])
    def test_supported_video_formats_are_accepted(self, client, ext):
        files = {"file": (f"clip.{ext}", make_fake_video_bytes(), f"video/{ext}")}
        r = client.post("/review/upload", files=files)
        assert r.status_code == 200, f".{ext} should be accepted"
        body = r.json()
        assert body["ok"] is True
        assert "upload_id" in body

    @pytest.mark.parametrize("ext", ["txt", "exe", "jpg", "gif", "wav", "pdf"])
    def test_unsupported_formats_return_400(self, client, ext):
        files = {"file": (f"file.{ext}", b"some data", "application/octet-stream")}
        r = client.post("/review/upload", files=files)
        assert r.status_code == 400
        assert "Unsupported" in r.json()["detail"]

    def test_empty_video_is_rejected(self, client):
        files = {"file": ("empty.mp4", b"", "video/mp4")}
        r = client.post("/review/upload", files=files)
        assert r.status_code == 400

    def test_uploaded_file_is_persisted_to_disk(self, client):
        files = {"file": ("clip.mp4", make_fake_video_bytes(), "video/mp4")}
        r = client.post("/review/upload", files=files)
        assert r.status_code == 200

        # The /review/upload endpoint writes the file under TMP_REVIEW_DIR
        saved = list(api.TMP_REVIEW_DIR.glob("review_*.mp4"))
        assert len(saved) == 1
        assert saved[0].stat().st_size > 0

    def test_each_upload_gets_a_unique_id(self, client):
        a = client.post("/review/upload",
                        files={"file": ("a.mp4", make_fake_video_bytes(), "video/mp4")})
        b = client.post("/review/upload",
                        files={"file": ("b.mp4", make_fake_video_bytes(), "video/mp4")})
        assert a.json()["upload_id"] != b.json()["upload_id"]


# ── Tests: person folder upload ─────────────────────────────────────────────

class TestPersonFolderUpload:
    """POST /people/import_folder — uploading multiple images for one person."""

    def test_imports_all_supplied_images(self, client):
        files = [
            ("files", ("a.jpg", make_jpeg_bytes(), "image/jpeg")),
            ("files", ("b.jpg", make_jpeg_bytes(), "image/jpeg")),
            ("files", ("c.png", make_png_bytes(), "image/png")),
        ]
        r = client.post("/people/import_folder",
                        data={"folder_name": "Alice"}, files=files)
        assert r.status_code == 200
        result = r.json()
        assert result["ok"] is True
        assert result["imported_images"] == 3
        assert result["person_name"] == "Alice"

    def test_non_image_files_are_filtered_out(self, client):
        files = [
            ("files", ("a.jpg",     make_jpeg_bytes(), "image/jpeg")),
            ("files", ("notes.txt", b"hello",          "text/plain")),
            ("files", ("readme.md", b"# Hi",           "text/markdown")),
        ]
        r = client.post("/people/import_folder",
                        data={"folder_name": "Alice"}, files=files)
        assert r.status_code == 200
        assert r.json()["imported_images"] == 1   # only the .jpg counts

    def test_folder_with_no_images_returns_400(self, client):
        files = [
            ("files", ("a.txt", b"hello",  "text/plain")),
            ("files", ("b.log", b"system", "text/plain")),
        ]
        r = client.post("/people/import_folder",
                        data={"folder_name": "Alice"}, files=files)
        assert r.status_code == 400

    def test_duplicate_folder_name_gets_unique_suffix(self, client):
        # Pre-create a folder so the new import has to suffix its name
        (api.DB_PATH / "Alice").mkdir()

        files = [("files", ("img.jpg", make_jpeg_bytes(), "image/jpeg"))]
        r = client.post("/people/import_folder",
                        data={"folder_name": "Alice"}, files=files)
        assert r.status_code == 200
        assert r.json()["person_name"] == "Alice_2"


# ── Tests: list, add, remove person ─────────────────────────────────────────

class TestPeopleCrud:
    """GET /people, POST /people/{name}, DELETE /people/{name}."""

    def test_list_people_when_empty(self, client):
        r = client.get("/people")
        assert r.status_code == 200
        assert r.json() == []

    def test_list_people_returns_names_from_gallery(self, client):
        api.system.gallery.list_people.return_value = ["Alice", "Bob", "Carol"]
        r = client.get("/people")
        assert r.json() == ["Alice", "Bob", "Carol"]

    def test_add_person_succeeds(self, client):
        api.system.gallery.add_person.return_value = ""   # no error
        files = {"file": ("alice.jpg", make_jpeg_bytes(), "image/jpeg")}
        r = client.post("/people/Alice", files=files)
        assert r.status_code == 200
        assert r.json()["ok"] is True

    def test_add_person_when_no_face_detected_returns_400(self, client):
        api.system.gallery.add_person.return_value = "No face detected in the uploaded image."
        files = {"file": ("nope.jpg", make_jpeg_bytes(), "image/jpeg")}
        r = client.post("/people/Alice", files=files)
        assert r.status_code == 400

    def test_remove_person_succeeds(self, client):
        api.system.gallery.remove_person.return_value = True
        r = client.delete("/people/Alice")
        assert r.status_code == 200

    def test_remove_nonexistent_person_returns_404(self, client):
        api.system.gallery.remove_person.return_value = False
        r = client.delete("/people/Nobody")
        assert r.status_code == 404


# ── Tests: internal helper functions ────────────────────────────────────────

class TestUploadHelpers:
    """Direct tests of the small helper functions used by the upload endpoints."""

    @pytest.mark.parametrize("name", [
        "photo.jpg", "photo.JPG", "photo.jpeg", "photo.png",
        "photo.bmp", "photo.webp",
    ])
    def test_is_image_file_accepts_supported_extensions(self, name):
        assert api._is_image_file(Path(name))

    @pytest.mark.parametrize("name", [
        "video.mp4", "doc.pdf", "script.py", "archive.zip", "no_extension",
    ])
    def test_is_image_file_rejects_other_extensions(self, name):
        assert not api._is_image_file(Path(name))

    def test_unique_folder_name_returns_input_when_unused(self, tmp_path):
        assert api._unique_folder_name(tmp_path, "Alice") == "Alice"

    def test_unique_folder_name_appends_suffix_on_conflict(self, tmp_path):
        (tmp_path / "Alice").mkdir()
        assert api._unique_folder_name(tmp_path, "Alice") == "Alice_2"

    def test_unique_folder_name_increments_until_free(self, tmp_path):
        for n in ("Alice", "Alice_2", "Alice_3"):
            (tmp_path / n).mkdir()
        assert api._unique_folder_name(tmp_path, "Alice") == "Alice_4"

    def test_sanitize_strips_and_collapses_whitespace(self):
        assert api._sanitize_person_name("  Alice  ") == "Alice"
        assert api._sanitize_person_name("Alice    Smith") == "Alice Smith"

    def test_sanitize_replaces_path_separators(self):
        assert api._sanitize_person_name("Alice/Smith") == "Alice-Smith"
        assert api._sanitize_person_name("Alice\\Smith") == "Alice-Smith"

    def test_sanitize_empty_name_returns_default(self):
        assert api._sanitize_person_name("") == "person"
        assert api._sanitize_person_name("   ") == "person"

    @pytest.mark.parametrize("seconds,expected", [
        (0,    "00:00"),
        (59,   "00:59"),
        (60,   "01:00"),
        (125,  "02:05"),
        (3661, "61:01"),
    ])
    def test_fmt_time_formats_seconds(self, seconds, expected):
        assert api._fmt_time(seconds) == expected

    def test_fmt_time_handles_negative_input(self):
        assert api._fmt_time(-5) == "00:00"
