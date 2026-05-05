"""
test_face_recognition.py
========================

Unit tests for the SEGP-G7 Facial Recognition System.

These tests cover the four most important pieces of pure logic in the
backend:

    1. cosine_similarity        (utils.py)        — the similarity metric
    2. crop_face                (utils.py)        — bounding-box cropping
    3. Gallery                  (gallery.py)      — face database management
    4. Face matching logic      (face_system.py)  — threshold-based identification

The InsightFace model itself is *not* loaded.  Instead, a fake model object
is injected wherever the real one would be used.  This makes the tests fast,
deterministic, and runnable on any machine — no GPU, no model download, no
camera required.

Place this file inside the same folder as gallery.py and utils.py
(i.e. program/backend_V2/) and run with:

    pytest test_face_recognition.py -v
"""

from __future__ import annotations

from unittest.mock import MagicMock

import cv2
import numpy as np
import pytest

from utils import cosine_similarity, crop_face
from gallery import Gallery


# ── Helpers ──────────────────────────────────────────────────────────────────

def make_fake_face(embedding, bbox=(10, 10, 50, 50)):
    """Build a fake face object that matches the InsightFace API surface
    (.embedding and .bbox attributes)."""
    face = MagicMock()
    face.embedding = np.asarray(embedding, dtype=np.float32)
    face.bbox = np.asarray(bbox, dtype=np.float32)
    return face


def make_test_image(width=100, height=100, color=(128, 128, 128)):
    """Build a solid-colour test image."""
    return np.full((height, width, 3), color, dtype=np.uint8)


def random_embedding(dim=512):
    """A unit-length random embedding, like the real ArcFace output."""
    v = np.random.rand(dim).astype(np.float32)
    return v / np.linalg.norm(v)


# ── Fixtures ─────────────────────────────────────────────────────────────────

@pytest.fixture
def tmp_db(tmp_path):
    """An empty database directory inside pytest's tmp_path."""
    db = tmp_path / "database"
    db.mkdir()
    return db


@pytest.fixture
def populated_db(tmp_db):
    """A database with three known people, each with one image."""
    for name in ("Alice", "Bob", "Carol"):
        person_dir = tmp_db / name
        person_dir.mkdir()
        cv2.imwrite(str(person_dir / "01.jpg"), make_test_image())
    return tmp_db


@pytest.fixture
def fake_model():
    """A fake InsightFace model.  Tests configure its .get() return value
    or side_effect to control which faces appear in each image."""
    return MagicMock()


# ── Tests: cosine_similarity ─────────────────────────────────────────────────

class TestCosineSimilarity:
    """The similarity metric used to compare face embeddings."""

    def test_identical_vectors_score_one(self):
        v = np.array([1.0, 2.0, 3.0])
        assert cosine_similarity(v, v) == pytest.approx(1.0)

    def test_orthogonal_vectors_score_zero(self):
        a = np.array([1.0, 0.0, 0.0])
        b = np.array([0.0, 1.0, 0.0])
        assert cosine_similarity(a, b) == pytest.approx(0.0)

    def test_opposite_vectors_score_negative_one(self):
        a = np.array([1.0, 2.0])
        b = np.array([-1.0, -2.0])
        assert cosine_similarity(a, b) == pytest.approx(-1.0)

    @pytest.mark.parametrize("scale", [0.1, 1.0, 100.0])
    def test_invariant_to_magnitude(self, scale):
        """Cosine similarity ignores vector magnitude — only direction matters."""
        a = np.array([1.0, 2.0, 3.0])
        b = np.array([4.0, 5.0, 6.0])
        baseline = cosine_similarity(a, b)
        scaled = cosine_similarity(a * scale, b)
        assert scaled == pytest.approx(baseline)


# ── Tests: crop_face ─────────────────────────────────────────────────────────

class TestCropFace:
    """Bounding-box cropping with optional margin, used to extract face regions."""

    def test_crop_returns_correct_region(self):
        img = make_test_image(200, 200)
        crop = crop_face(img, (50, 60, 150, 180))
        # Shape is (height, width, channels)
        assert crop.shape == (120, 100, 3)

    def test_crop_with_margin_expands_region(self):
        img = make_test_image(200, 200)
        no_margin = crop_face(img, (50, 50, 100, 100))
        with_margin = crop_face(img, (50, 50, 100, 100), margin=0.5)
        assert with_margin.shape[0] > no_margin.shape[0]
        assert with_margin.shape[1] > no_margin.shape[1]

    def test_crop_clamps_to_image_bounds(self):
        """A margin large enough to push the box past the image edge must
        clamp to the image — never index out of range."""
        img = make_test_image(100, 100)
        crop = crop_face(img, (0, 0, 50, 50), margin=2.0)
        assert crop.shape[0] <= 100
        assert crop.shape[1] <= 100


# ── Tests: Gallery ───────────────────────────────────────────────────────────

class TestGallery:
    """The face database — loads people folders, manages embeddings,
    supports add and remove."""

    def test_empty_database_has_no_people(self, tmp_db, fake_model):
        fake_model.get.return_value = []
        gallery = Gallery(str(tmp_db), fake_model)
        assert gallery.list_people() == []
        assert gallery.embeddings.size == 0

    def test_loads_known_faces_from_folders(self, populated_db, fake_model):
        # Each call to model.get() returns one face with a unique random embedding
        fake_model.get.side_effect = lambda _img: [make_fake_face(random_embedding())]
        gallery = Gallery(str(populated_db), fake_model)
        assert sorted(gallery.list_people()) == ["Alice", "Bob", "Carol"]
        assert gallery.embeddings.shape == (3, 512)

    def test_embeddings_are_unit_normalised(self, populated_db, fake_model):
        # Return raw, unnormalised embeddings — Gallery should normalise them
        fake_model.get.side_effect = lambda _img: [
            make_fake_face(np.random.rand(512).astype(np.float32) * 100)
        ]
        gallery = Gallery(str(populated_db), fake_model)
        norms = np.linalg.norm(gallery.embeddings, axis=1)
        np.testing.assert_allclose(norms, np.ones(len(norms)), rtol=1e-5)

    def test_skips_images_without_detectable_face(self, populated_db, fake_model):
        # Folders are loaded alphabetically: Alice, Bob, Carol.
        # Make Alice's image return no faces.
        fake_model.get.side_effect = [
            [],                                      # Alice — no face detected
            [make_fake_face(random_embedding())],    # Bob   — one face
            [make_fake_face(random_embedding())],    # Carol — one face
        ]
        gallery = Gallery(str(populated_db), fake_model)
        assert "Alice" not in gallery.names
        assert sorted(gallery.names) == ["Bob", "Carol"]

    def test_remove_person_deletes_folder_and_reloads(self, populated_db, fake_model):
        fake_model.get.side_effect = lambda _img: [make_fake_face(random_embedding())]
        gallery = Gallery(str(populated_db), fake_model)

        assert "Bob" in gallery.list_people()
        assert gallery.remove_person("Bob") is True
        assert not (populated_db / "Bob").exists()
        assert "Bob" not in gallery.list_people()

    def test_remove_nonexistent_person_returns_false(self, populated_db, fake_model):
        fake_model.get.side_effect = lambda _img: [make_fake_face(random_embedding())]
        gallery = Gallery(str(populated_db), fake_model)
        assert gallery.remove_person("Nobody") is False

    def test_add_person_with_no_face_returns_error(self, tmp_db, fake_model):
        fake_model.get.return_value = []   # no face will be detected
        gallery = Gallery(str(tmp_db), fake_model)

        _, buf = cv2.imencode(".jpg", make_test_image(color=(200, 200, 200)))
        err = gallery.add_person("Dave", buf.tobytes())
        assert err != ""
        assert "no face" in err.lower()

    def test_add_person_with_invalid_bytes_returns_error(self, tmp_db, fake_model):
        fake_model.get.return_value = []
        gallery = Gallery(str(tmp_db), fake_model)
        err = gallery.add_person("Dave", b"this is definitely not an image")
        assert err != ""
        assert "decode" in err.lower()


# ── Tests: face matching logic ───────────────────────────────────────────────

class TestFaceMatching:
    """Tests the core matching logic from FaceSystem._run_inference: given a
    query embedding, the gallery embeddings, and a threshold, decide which
    person (if any) the query corresponds to.

    This logic is reproduced as a static helper so it can be tested in
    isolation, without instantiating a FaceSystem (which would load the
    real InsightFace model)."""

    THRESHOLD = 0.4

    @staticmethod
    def match(query, gallery_embeddings, gallery_names, threshold):
        """Mirrors the logic inside FaceSystem._run_inference."""
        emb = query / np.linalg.norm(query)
        if gallery_embeddings.size == 0:
            return "Unknown", 0.0
        sims = np.dot(gallery_embeddings, emb)
        best_idx = int(np.argmax(sims))
        best_score = float(sims[best_idx])
        name = gallery_names[best_idx] if best_score > threshold else "Unknown"
        return name, best_score

    def test_exact_match_identifies_correct_person(self):
        alice = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        bob = np.array([0.0, 1.0, 0.0], dtype=np.float32)
        gallery = np.stack([alice, bob])
        names = ["Alice", "Bob"]

        name, score = self.match(alice.copy(), gallery, names, self.THRESHOLD)
        assert name == "Alice"
        assert score == pytest.approx(1.0)

    def test_low_similarity_returns_unknown(self):
        alice = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        gallery = alice[np.newaxis, :]
        # Query is mostly orthogonal to Alice — similarity well below threshold
        query = np.array([0.3, 1.0, 0.0], dtype=np.float32)
        name, _ = self.match(query, gallery, ["Alice"], threshold=0.4)
        assert name == "Unknown"

    def test_picks_best_match_when_multiple_candidates(self):
        alice = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        bob = np.array([0.7, 0.7, 0.0], dtype=np.float32)
        carol = np.array([0.0, 1.0, 0.0], dtype=np.float32)
        gallery = np.stack([
            alice / np.linalg.norm(alice),
            bob / np.linalg.norm(bob),
            carol / np.linalg.norm(carol),
        ])
        names = ["Alice", "Bob", "Carol"]
        # Query is closest to Bob's direction
        query = np.array([0.6, 0.8, 0.0], dtype=np.float32)
        name, _ = self.match(query, gallery, names, self.THRESHOLD)
        assert name == "Bob"

    def test_empty_gallery_always_returns_unknown(self):
        query = np.array([1.0, 2.0, 3.0], dtype=np.float32)
        name, score = self.match(query, np.empty((0,)), [], self.THRESHOLD)
        assert name == "Unknown"
        assert score == 0.0

    @pytest.mark.parametrize("threshold,expected_name", [
        (0.30, "Alice"),     # score ≈ 0.55, well above threshold
        (0.50, "Alice"),     # score ≈ 0.55, just above threshold
        (0.60, "Unknown"),   # score ≈ 0.55, below threshold
    ])
    def test_threshold_controls_match_decision(self, threshold, expected_name):
        """The same query against the same gallery should be classified
        differently depending on the threshold."""
        alice = np.array([1.0, 0.0], dtype=np.float32)
        gallery = alice[np.newaxis, :]
        # Vector chosen to give cosine similarity ≈ 0.55 with [1, 0]
        query = np.array([0.55, 0.835], dtype=np.float32)

        name, score = self.match(query, gallery, ["Alice"], threshold)
        assert score == pytest.approx(0.55, abs=0.01)
        assert name == expected_name
