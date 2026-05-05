from __future__ import annotations
import os
import shutil
import cv2
import numpy as np


class Gallery:
    """
    Loads and manages:
        database/
            Alice/  photo1.jpg ...
            Bob/    photo1.jpg ...
    """

    def __init__(self, db_path: str, model):
        self.db_path = db_path
        self.model = model
        self._lock = __import__("threading").Lock()

        self.embeddings: np.ndarray = np.empty((0,), dtype=np.float32)
        self.names: list[str] = []

        os.makedirs(db_path, exist_ok=True)
        self._load()
        print(f"[Gallery] Loaded {len(self.names)} face(s) from '{db_path}'")

    def list_people(self) -> list[str]:
        return sorted({n for n in self.names})

    def add_person(self, name: str, img_bytes: bytes) -> str:
        """
        Decode image bytes, extract the largest face embedding, save the image,
        and hot-reload the gallery. Returns an error string or empty string on success.
        """
        nparr = np.frombuffer(img_bytes, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if img is None:
            return "Could not decode image."

        faces = self.model.get(img)
        if not faces:
            return "No face detected in the uploaded image."

        person_dir = os.path.join(self.db_path, name)
        os.makedirs(person_dir, exist_ok=True)

        # Name the file by count so multiple uploads per person are supported
        count = len(os.listdir(person_dir))
        img_path = os.path.join(person_dir, f"{count:04d}.jpg")
        cv2.imwrite(img_path, img)

        self.reload()
        return ""

    def remove_person(self, name: str) -> bool:
        person_dir = os.path.join(self.db_path, name)
        if not os.path.isdir(person_dir):
            return False
        shutil.rmtree(person_dir)
        self.reload()
        return True

    def reload(self):
        """Re-scan the database directory and rebuild embeddings in place."""
        raw, names = [], []

        for person in sorted(os.listdir(self.db_path)):
            person_path = os.path.join(self.db_path, person)
            if not os.path.isdir(person_path):
                continue
            for img_name in os.listdir(person_path):
                img_path = os.path.join(person_path, img_name)
                img = cv2.imread(img_path)
                if img is None:
                    continue
                faces = self.model.get(img)
                if not faces:
                    continue
                face = max(faces, key=lambda f: (f.bbox[2]-f.bbox[0])*(f.bbox[3]-f.bbox[1]))
                raw.append(face.embedding)
                names.append(person)

        if raw:
            mat = np.array(raw, dtype=np.float32)
            mat = mat / np.linalg.norm(mat, axis=1, keepdims=True)
        else:
            mat = np.empty((0,), dtype=np.float32)

        with self._lock:
            self.embeddings = mat
            self.names = names

        print(f"[Gallery] Reloaded - {len(names)} face(s)")

    def _load(self):
        self.reload()
