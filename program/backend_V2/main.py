import cv2
import threading
from face_system import FaceSystem

# ── Configuration ─────────────────────────────────────────────────────────────

CAMERA_SOURCES = [
    0,      # built-in laptop webcam
    1,      # spare USB webcam (add more integers or RTSP URLs as needed)
    # "rtsp://user:pass@192.168.1.10:554/stream",
]

DET_SIZE    = (320, 320)   # detection input size; (160,160) for more speed
SKIP_FRAMES = 2            # infer every Nth frame — 2 is fine with GPU

# ── Shared system (one model, one inference thread) ───────────────────────────

system = FaceSystem("database", det_size=DET_SIZE, skip_frames=SKIP_FRAMES)

# ── Per-camera worker ─────────────────────────────────────────────────────────

def camera_worker(camera_id: int, source):
    system.register_camera(camera_id)

    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        print(f"[Camera {camera_id}] Could not open source: {source}")
        return

    window = f"Camera {camera_id}"

    while True:
        ret, frame = cap.read()
        if not ret:
            print(f"[Camera {camera_id}] Stream ended or read failed.")
            break

        # submit_frame internally does frame.copy() before queuing
        system.submit_frame(camera_id, frame)

        # get_results is non-blocking — returns last known results immediately
        results = system.get_results(camera_id)
        _draw_results(frame, results)

        cv2.imshow(window, frame)
        if cv2.waitKey(1) & 0xFF == ord("q"):
            break

    cap.release()
    cv2.destroyWindow(window)


def _draw_results(frame, results):
    # Boxes are plain pixel coords from the inference frame.
    # Because submit_frame always stores the LATEST frame (no queue buildup),
    # results are never more than skip_frames behind — aligned correctly.
    for box, name, score in results:
        x1, y1 = int(box[0]), int(box[1])
        x2, y2 = int(box[2]), int(box[3])
        color = (0, 255, 0) if name != "Unknown" else (0, 0, 255)
        cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
        cv2.putText(frame, f"{name} {score:.2f}", (x1, y1 - 10),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, color, 2)


# ── Launch ────────────────────────────────────────────────────────────────────

threads = []
for i, src in enumerate(CAMERA_SOURCES):
    t = threading.Thread(target=camera_worker, args=(i, src), daemon=True)
    t.start()
    threads.append(t)

for t in threads:
    t.join()

cv2.destroyAllWindows()
