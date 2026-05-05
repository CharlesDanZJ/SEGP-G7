from __future__ import annotations
import threading
import numpy as np
import onnxruntime
from insightface.app import FaceAnalysis
from gallery import Gallery


def _best_provider():
    providers = onnxruntime.get_available_providers()
    if "TensorrtExecutionProvider" in providers:
        print("[FaceSystem] Using TensorRT - first run compiles kernels (~30s), then cached.")
        return "tensorrt"
    if "CUDAExecutionProvider" in providers:
        print("[FaceSystem] Using CUDA GPU.")
        return "cuda"
    print(
        "[FaceSystem] WARNING: No GPU provider found, falling back to CPU.\n"
        "  To fix: pip uninstall onnxruntime && pip install onnxruntime-gpu\n"
        f"  Available providers: {providers}"
    )
    return "cpu"


class FaceSystem:
    """
    Live cameras:   register_camera / submit_frame / get_results
    Video review:   process_video_frame (blocking, called directly by review worker)
    """

    def __init__(self, db_path, det_size=(320, 320), skip_frames=2):
        print("[FaceSystem] Loading InsightFace...")

        self.skip_frames = skip_frames
        self._provider = _best_provider()

        self.model = FaceAnalysis(name="buffalo_l")
        ctx = 0 if self._provider in ("tensorrt", "cuda") else -1
        self.model.prepare(ctx_id=ctx, det_size=det_size)

        self.gallery = Gallery(db_path, self.model)

        self._latest_frames:  dict[int, np.ndarray | None] = {}
        self._latest_results: dict[int, list] = {}
        self._frame_counters: dict[int, int] = {}
        self._has_new_frame:  dict[int, bool] = {}

        self._lock = threading.Lock()
        self._new_frame_event = threading.Event()

        self._infer_lock = threading.Lock()

        self._worker = threading.Thread(target=self._inference_loop, daemon=True)
        self._worker.start()

        print("[FaceSystem] Ready.")


    def register_camera(self, camera_id: int):
        with self._lock:
            self._latest_frames[camera_id]  = None
            self._latest_results[camera_id] = []
            self._frame_counters[camera_id] = 0
            self._has_new_frame[camera_id]  = False
        print(f"[FaceSystem] Registered camera {camera_id}")

    def submit_frame(self, camera_id: int, frame):
        with self._lock:
            self._frame_counters[camera_id] += 1
            if self._frame_counters[camera_id] % self.skip_frames != 0:
                return
            self._latest_frames[camera_id] = frame.copy()
            self._has_new_frame[camera_id] = True
        self._new_frame_event.set()

    def get_results(self, camera_id: int) -> list:
        with self._lock:
            return self._latest_results.get(camera_id, [])

    def get_annotated_jpeg(self, camera_id: int) -> bytes | None:
        """Return the latest frame with boxes drawn, encoded as JPEG bytes."""
        with self._lock:
            frame = self._latest_frames.get(camera_id)
            results = self._latest_results.get(camera_id, [])
        if frame is None:
            return None
        out = frame.copy()
        _draw(out, results)
        _, buf = cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, 70])
        return buf.tobytes()


    def process_video_frame(self, frame, threshold=0.4) -> list:
        """Run inference on a single frame synchronously. Thread-safe."""
        with self._infer_lock:
            return self._run_inference(frame, threshold)


    def _inference_loop(self):
        while True:
            self._new_frame_event.wait()
            self._new_frame_event.clear()

            to_process = {}
            with self._lock:
                for cam_id, has_new in self._has_new_frame.items():
                    if has_new and self._latest_frames[cam_id] is not None:
                        to_process[cam_id] = self._latest_frames[cam_id]
                        self._has_new_frame[cam_id] = False

            for cam_id, frame in to_process.items():
                with self._infer_lock:
                    results = self._run_inference(frame)
                with self._lock:
                    self._latest_results[cam_id] = results

    def _run_inference(self, frame, threshold=0.4) -> list:
        faces = self.model.get(frame)
        results = []
        for face in faces:
            emb = face.embedding / np.linalg.norm(face.embedding)
            if self.gallery.embeddings.ndim == 1 and self.gallery.embeddings.size == 0:
                name, score = "Unknown", 0.0
            else:
                sims = np.dot(self.gallery.embeddings, emb)
                best_idx = int(np.argmax(sims))
                best_score = float(sims[best_idx])
                name = self.gallery.names[best_idx] if best_score > threshold else "Unknown"
                score = best_score
            box = face.bbox.astype(int)
            results.append((box, name, score))
        return results


def _draw(frame, results):
    import cv2
    for box, name, score in results:
        x1, y1, x2, y2 = box
        color = (0, 255, 0) if name != "Unknown" else (0, 0, 255)
        cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
        cv2.putText(frame, f"{name} {score:.2f}", (x1, y1 - 10),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, color, 2)

import cv2  # noqa: E402 - needed by get_annotated_jpeg
