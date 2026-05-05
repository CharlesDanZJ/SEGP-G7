from __future__ import annotations

"""
api.py - FastAPI backend for backend_V2.

Original backend_V2 endpoints are preserved, and compatibility endpoints are added so
an existing Electron frontend can connect to backend_V2 without using program/backend.
"""

import asyncio
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import List, Tuple

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

from face_system import FaceSystem

IS_WINDOWS = platform.system() == "Windows"

# Load config relative to this file so startup works from any cwd.
BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"
try:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        CONFIG = json.load(f)
except json.JSONDecodeError as e:
    print(
        f"\n[ERROR] config.json is not valid JSON: {e}\n"
        f"  File: {CONFIG_PATH}\n"
        f"  Tip : Each camera entry in the 'cameras' array must be separated by a comma.\n"
        f"  Example:\n"
        f'    {{ "id": 0, "name": "CAM 1", "source": 0 }},\n'
        f'    {{ "id": 1, "name": "CAM 2", "source": 1 }}\n'
    )
    raise SystemExit(1)

DET_SIZE = tuple(CONFIG["det_size"])


# ── Camera source remapping ───────────────────────────────────────────────────
# config.json defines how many camera slots exist (CAM 1, CAM 2, ...).
# On Windows we detect which physical devices are built-in vs USB and remap the
# OpenCV source indices so that:
#   - Built-in cameras get the lowest source indices (CAM 1, CAM 2, ...)
#   - USB/external cameras get the higher source indices (CAM 3+, ...)
# If detection fails, the config.json source values are used as-is.

def _enumerate_windows_cameras() -> list[dict]:
    """Use PowerShell to list camera devices and classify as built-in vs USB.

    Returns a list of dicts sorted by the OS enumeration order:
      [{"name": ..., "is_usb": bool, "device_id": ..., "os_index": int}, ...]
    """
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "Get-PnpDevice -Class Camera -Status OK | "
             "Select-Object -Property FriendlyName, InstanceId | "
             "ConvertTo-Json -Compress"],
            capture_output=True, text=True, timeout=10
        )
        if result.returncode != 0:
            return []
        data = json.loads(result.stdout)
        if isinstance(data, dict):
            data = [data]  # single device returns a dict, not a list
        devices = []
        for i, dev in enumerate(data):
            name = dev.get("FriendlyName", "")
            instance_id = dev.get("InstanceId", "")
            is_usb = "USB" in instance_id.upper()
            devices.append({"name": name, "is_usb": is_usb, "device_id": instance_id, "os_index": i})
        return devices
    except Exception as e:
        print(f"[Camera] PowerShell enumeration failed: {e}")
        return []


def _remap_camera_sources(cameras: list[dict]) -> list[dict]:
    """Remap config.json camera source indices so built-in cameras come first.

    The number of camera slots is always determined by config.json.
    Only the 'source' field is remapped based on detected hardware.
    """
    if not IS_WINDOWS:
        return cameras

    devices = _enumerate_windows_cameras()
    if not devices:
        print("[Camera] Could not enumerate cameras; using config.json sources as-is")
        return cameras

    # Sort: built-in first, USB last. Within each group, keep OS order.
    built_in = [d for d in devices if not d["is_usb"]]
    usb = [d for d in devices if d["is_usb"]]
    sorted_devices = built_in + usb

    # Build a mapping: new_position -> original OS index
    # e.g. if OS gives [webcam(0), usb(1), ir(2)] and we want [webcam, ir, usb]
    #   then sorted is [webcam(os0), ir(os2), usb(os1)]
    #   so source_map = {0: 0, 1: 2, 2: 1}
    source_map = {}
    for new_idx, dev in enumerate(sorted_devices):
        source_map[new_idx] = dev["os_index"]

    remapped = []
    for cam in cameras:
        cam_copy = dict(cam)
        old_source = cam_copy["source"]
        if old_source in source_map:
            cam_copy["source"] = source_map[old_source]
        # Attach device info for logging (if we have info for this slot)
        if old_source < len(sorted_devices):
            dev = sorted_devices[old_source]
            cam_copy["_device_name"] = dev["name"]
            cam_copy["_is_usb"] = dev["is_usb"]
        remapped.append(cam_copy)

    return remapped


CAMERAS = _remap_camera_sources(CONFIG.get("cameras", []))
SKIP = CONFIG["skip_frames"]
DB_PATH = (BASE_DIR / CONFIG["db_path"]).resolve()
TMP_REVIEW_DIR = BASE_DIR / "tmp_reviews"
REVIEW_UPLOAD_CANCEL_GRACE_SECONDS = 120
DEFAULT_THRESHOLD = 0.4
ALLOWED_REVIEW_VIDEO_EXTENSIONS = {".mp4", ".avi", ".mov", ".webm", ".mkv", ".m4v"}

system = FaceSystem(str(DB_PATH), det_size=DET_SIZE, skip_frames=SKIP)

_event_queue: deque = deque(maxlen=200)
_event_subscribers: list[asyncio.Queue] = []
_event_lock = threading.Lock()
_latest_jpegs: dict = {}
_frame_lock = threading.Lock()
_review_jobs: dict[str, dict] = {}
_camera_status: dict[int, dict] = {}
_camera_status_lock = threading.Lock()
_camera_threads: dict[int, threading.Thread] = {}
_camera_stop_events: dict[int, threading.Event] = {}
_pending_review_uploads: dict[str, dict] = {}
_pending_review_lock = threading.Lock()
_draw_recognition_enabled = False          # toggled by /recognition/enable|disable
PENDING_REVIEW_UPLOAD_TTL_SECONDS = 5
REVIEW_JOB_STALE_SECONDS = 8
REVIEW_JOB_WATCHDOG_INTERVAL_SECONDS = 2

app = FastAPI(title="Surveillance Dashboard API", version="2.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")


def _register_pending_review_upload(upload_id: str, path: Path, source_name: str) -> None:
    with _pending_review_lock:
        _pending_review_uploads[upload_id] = {
            "path": str(path),
            "source_name": source_name,
            "created_at": time.time(),
        }


def _pop_pending_review_upload(upload_id: str) -> dict | None:
    with _pending_review_lock:
        return _pending_review_uploads.pop(upload_id, None)


def _delete_pending_review_upload(upload_id: str) -> bool:
    pending = _pop_pending_review_upload(upload_id)
    if not pending:
        return False
    try:
        Path(pending["path"]).unlink(missing_ok=True)
    except Exception:
        pass
    return True


def _schedule_pending_review_cleanup(upload_id: str, delay_seconds: int = PENDING_REVIEW_UPLOAD_TTL_SECONDS) -> None:
    def _cleanup():
        _delete_pending_review_upload(upload_id)

    timer = threading.Timer(delay_seconds, _cleanup)
    timer.daemon = True
    timer.start()


def _cleanup_stale_review_uploads(max_age_seconds: int = REVIEW_UPLOAD_CANCEL_GRACE_SECONDS) -> None:
    """Delete abandoned temp review upload files.

    Active review job videos are left alone. Only upload-in-progress `.part` files and
    obviously stale leftover temp videos are removed.
    """
    TMP_REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    now = time.time()
    active_paths = set()
    for job in _review_jobs.values():
        tmp_path = job.get("tmp_path")
        if tmp_path:
            active_paths.add(str(Path(tmp_path).resolve()))
    with _pending_review_lock:
        for pending in _pending_review_uploads.values():
            pending_path = pending.get("path")
            if pending_path:
                active_paths.add(str(Path(pending_path).resolve()))

    for path in TMP_REVIEW_DIR.iterdir():
        if not path.is_file():
            continue
        try:
            resolved = str(path.resolve())
        except Exception:
            resolved = str(path)
        if resolved in active_paths:
            continue

        suffixes = path.suffixes
        is_partial = path.suffix == ".part"
        is_review_video = len(suffixes) >= 1 and path.name.startswith("review_")
        if not (is_partial or is_review_video):
            continue

        try:
            age = now - path.stat().st_mtime
        except FileNotFoundError:
            continue

        if is_partial or age > max_age_seconds:
            try:
                path.unlink(missing_ok=True)
            except Exception:
                pass


@app.on_event("startup")
def _startup_cleanup_review_uploads() -> None:
    _cleanup_stale_review_uploads(max_age_seconds=0)


def _set_camera_status(cam_id: int, cam_name: str, state: str, message: str, active: bool = False) -> None:
    with _camera_status_lock:
        _camera_status[cam_id] = {
            "camera_id": cam_id,
            "camera_name": cam_name,
            "state": state,
            "message": message,
            "active": active,
            "updated_at": datetime.now().isoformat(timespec="seconds"),
        }


def _get_camera_status_snapshot() -> list[dict]:
    with _camera_status_lock:
        snapshot = []
        for cam in CAMERAS:
            status = _camera_status.get(cam["id"], {
                "camera_id": cam["id"],
                "camera_name": cam["name"],
                "state": "idle",
                "message": "Camera worker not started.",
                "active": False,
                "updated_at": None,
            }).copy()
            status["source"] = cam.get("source")
            snapshot.append(status)
        return snapshot


def _camera_worker(cam: dict, stop_event: threading.Event):
    cam_id = cam["id"]
    cam_name = cam["name"]
    source = cam["source"]

    system.register_camera(cam_id)
    last_names: set[str] = set()
    cap = None

    while not stop_event.is_set():
        if cap is None or not cap.isOpened():
            _set_camera_status(cam_id, cam_name, "connecting", f"Opening camera source: {source}")
            # On Windows, use DirectShow backend for reliable USB camera support.
            # The default MSMF backend sometimes delivers black frames for USB cameras.
            if IS_WINDOWS:
                cap = cv2.VideoCapture(source, cv2.CAP_DSHOW)
            else:
                cap = cv2.VideoCapture(source)
            if not cap.isOpened():
                print(f"[Camera {cam_id}] Could not open: {source}")
                _set_camera_status(cam_id, cam_name, "failed", f"Could not open source: {source}")
                try:
                    cap.release()
                except Exception:
                    pass
                cap = None
                stop_event.wait(3)
                continue
            # Request 1280×720 (16:9) to match the native Windows camera resolution.
            # If the camera doesn't support it, OpenCV falls back to its closest mode.
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
            # Some USB cameras need a few frames to warm up and deliver non-black images.
            for _ in range(5):
                cap.read()
            _set_camera_status(cam_id, cam_name, "running", "Streaming and recognition active.", active=True)

        ret, frame = cap.read()
        if not ret:
            _set_camera_status(cam_id, cam_name, "reconnecting", "Signal lost. Retrying camera connection...")
            stop_event.wait(1)
            try:
                cap.release()
            except Exception:
                pass
            cap = None
            continue

        if stop_event.is_set():
            break

        system.submit_frame(cam_id, frame)
        results = system.get_results(cam_id)

        display = frame.copy()
        if _draw_recognition_enabled:
            _draw_results(display, results)
        _, buf = cv2.imencode(".jpg", display, [cv2.IMWRITE_JPEG_QUALITY, 75])
        with _frame_lock:
            _latest_jpegs[cam_id] = buf.tobytes()

        current_names = {name for _, name, _ in results if name != "Unknown"}
        new_names = current_names - last_names
        for name in new_names:
            _emit_event({
                "camera_id": cam_id,
                "camera_name": cam_name,
                "name": name,
                "timestamp": datetime.now().strftime("%Y-%m-%d \u2022 %H:%M:%S"),
            })
        last_names = current_names

    if cap is not None:
        try:
            cap.release()
        except Exception:
            pass

    with _frame_lock:
        _latest_jpegs.pop(cam_id, None)

    _set_camera_status(cam_id, cam_name, "idle", "Camera worker stopped.")


def _emit_event(event: dict):
    with _event_lock:
        _event_queue.append(event)
        for q in list(_event_subscribers):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass


def _is_image_file(p: Path) -> bool:
    return p.suffix.lower() in {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def _unique_folder_name(parent: Path, name: str) -> str:
    candidate = name
    i = 2
    while (parent / candidate).exists():
        candidate = f"{name}_{i}"
        i += 1
    return candidate


def _safe_copy_file(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        stem, suf = dst.stem, dst.suffix
        i = 2
        alt = dst.with_name(f"{stem}_{i}{suf}")
        while alt.exists():
            i += 1
            alt = dst.with_name(f"{stem}_{i}{suf}")
        dst = alt
    shutil.copy2(src, dst)


def _copy_dataset(src: Path, dst_db: Path) -> int:
    if not src.exists() or not src.is_dir():
        raise ValueError(f"Dataset folder not found: {src}")

    subdirs = [p for p in src.iterdir() if p.is_dir() and not p.name.startswith(".")]
    imported = 0

    if subdirs:
        for person_dir in subdirs:
            person_name = person_dir.name.strip() or "person"
            target_name = _unique_folder_name(dst_db, person_name)
            target_dir = dst_db / target_name
            for f in person_dir.rglob("*"):
                if f.is_file() and _is_image_file(f):
                    _safe_copy_file(f, target_dir / f.name)
                    imported += 1
    else:
        folder_name = _unique_folder_name(dst_db, f"{src.name or 'dataset'}")
        target_dir = dst_db / folder_name
        for f in src.iterdir():
            if f.is_file() and _is_image_file(f):
                _safe_copy_file(f, target_dir / f.name)
                imported += 1

    return imported


def _sanitize_person_name(name: str) -> str:
    cleaned = " ".join((name or "").strip().split())
    cleaned = cleaned.replace("/", "-").replace("\\", "-")
    return cleaned or "person"


def _import_uploaded_person_folder(folder_name: str, uploads: list[UploadFile], dst_db: Path) -> dict:
    person_name = _sanitize_person_name(folder_name)
    if not uploads:
        raise ValueError("No files were uploaded.")

    image_uploads = [u for u in uploads if _is_image_file(Path(u.filename or ""))]
    if not image_uploads:
        raise ValueError("The selected folder does not contain any supported image files.")

    target_name = _unique_folder_name(dst_db, person_name)
    target_dir = dst_db / target_name
    target_dir.mkdir(parents=True, exist_ok=True)

    saved_files: list[str] = []
    for upload in image_uploads:
        original_name = Path(upload.filename or "image.jpg").name
        destination = target_dir / original_name
        if destination.exists():
            stem, suf = destination.stem, destination.suffix
            idx = 2
            while True:
                candidate = target_dir / f"{stem}_{idx}{suf}"
                if not candidate.exists():
                    destination = candidate
                    break
                idx += 1

        with destination.open("wb") as f:
            shutil.copyfileobj(upload.file, f)
        saved_files.append(destination.name)

    return {
        "person_name": target_name,
        "imported_images": len(saved_files),
        "saved_files": saved_files,
    }


class FaceResult(BaseModel):
    box: Tuple[int, int, int, int]
    name: str
    confidence: float


class RecognizeResponse(BaseModel):
    faces: List[FaceResult]
    num_faces: int


class ImportRequest(BaseModel):
    folder_path: str


class ReviewStartRequest(BaseModel):
    upload_id: str


@app.on_event("startup")
def _startup() -> None:
    DB_PATH.mkdir(parents=True, exist_ok=True)
    TMP_REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    # Log camera config with remapped sources (built-in first, USB last).
    for cam in CAMERAS:
        dev_name = cam.get("_device_name", "unknown")
        cam_type = "USB/external" if cam.get("_is_usb") else "built-in"
        print(f"[Camera] {cam['name']} -> source {cam['source']} ({cam_type}: {dev_name})")
    print(f"[Camera] Total: {len(CAMERAS)} camera(s) from config.json")
    for cam in CAMERAS:
        _set_camera_status(cam["id"], cam["name"], "idle", "Camera worker not started.")

_camera_threads_started = False

def start_camera_workers() -> dict:
    global _camera_threads_started
    started_now = False

    for cam in CAMERAS:
        cam_id = cam["id"]
        thread = _camera_threads.get(cam_id)
        if thread and thread.is_alive():
            continue

        stop_event = threading.Event()
        _camera_stop_events[cam_id] = stop_event
        _set_camera_status(cam_id, cam["name"], "starting", "Starting camera worker thread...")
        t = threading.Thread(target=_camera_worker, args=(cam, stop_event), daemon=True)
        t.start()
        _camera_threads[cam_id] = t
        started_now = True

    if started_now:
        _camera_threads_started = True

    statuses = _get_camera_status_snapshot()
    return {
        "started": started_now,
        "already_running": _camera_threads_started and not started_now,
        "workers_started": _camera_threads_started,
        "total": len(statuses),
        "active": sum(1 for s in statuses if s.get("active")),
        "failed": sum(1 for s in statuses if s.get("state") == "failed"),
        "cameras": statuses,
    }


def stop_camera_workers() -> dict:
    global _camera_threads_started

    running_ids: list[int] = []
    for cam in CAMERAS:
        cam_id = cam["id"]
        thread = _camera_threads.get(cam_id)
        if thread and thread.is_alive():
            running_ids.append(cam_id)
            _set_camera_status(cam_id, cam["name"], "stopping", "Stopping camera worker thread...")
            stop_event = _camera_stop_events.get(cam_id)
            if stop_event is not None:
                stop_event.set()

    for cam_id in running_ids:
        thread = _camera_threads.get(cam_id)
        if thread:
            thread.join(timeout=4)
        _camera_threads.pop(cam_id, None)
        _camera_stop_events.pop(cam_id, None)

    if not running_ids:
        for cam in CAMERAS:
            _set_camera_status(cam["id"], cam["name"], "idle", "Camera worker not started.")

    _camera_threads_started = False
    statuses = _get_camera_status_snapshot()
    return {
        "stopped": bool(running_ids),
        "already_stopped": not bool(running_ids),
        "workers_started": False,
        "total": len(statuses),
        "active": sum(1 for s in statuses if s.get("active")),
        "failed": sum(1 for s in statuses if s.get("state") == "failed"),
        "cameras": statuses,
    }


# Do not start cameras automatically on backend startup.
# The Electron Live Scan page uses its own camera toggle button.
# If needed later, camera workers can be started manually.
# for cam in CAMERAS:
#     t = threading.Thread(target=_camera_worker, args=(cam,), daemon=True)
#     t.start()


# Original backend_V2 endpoints
@app.get("/cameras")
def list_cameras():
    # Return camera list (strip internal fields like device_id for the frontend)
    return [{"id": c["id"], "name": c["name"], "source": c["source"]} for c in CAMERAS]


@app.get("/stream/{camera_id}")
def stream(camera_id: int):
    cam_ids = {c["id"] for c in CAMERAS}
    if camera_id not in cam_ids:
        raise HTTPException(404, "Camera not found")

    def generate():
        while True:
            with _frame_lock:
                jpeg = _latest_jpegs.get(camera_id)
            if jpeg:
                yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpeg + b"\r\n"
            # If no frame is available yet, loop without yielding so Chromium
            # keeps the connection open and waits rather than failing the img load.
            time.sleep(0.033)

    return StreamingResponse(generate(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/events")
async def events():
    q: asyncio.Queue = asyncio.Queue(maxsize=50)
    with _event_lock:
        _event_subscribers.append(q)
        history = list(_event_queue)

    async def stream_events():
        try:
            for ev in history[-20:]:
                yield f"data: {json.dumps(ev)}\n\n"
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {json.dumps(ev)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            with _event_lock:
                if q in _event_subscribers:
                    _event_subscribers.remove(q)

    return StreamingResponse(stream_events(), media_type="text/event-stream")


@app.get("/people")
def list_people():
    return system.gallery.list_people()


@app.post("/people/import_folder")
async def import_person_folder(
    folder_name: str = Form(...),
    files: list[UploadFile] = File(...),
):
    try:
        result = _import_uploaded_person_folder(folder_name, files, DB_PATH)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    finally:
        for upload in files:
            try:
                await upload.close()
            except Exception:
                pass

    system.gallery.reload()
    return {
        "ok": True,
        "person_name": result["person_name"],
        "imported_images": result["imported_images"],
        "saved_files": result["saved_files"],
        "message": f"Imported folder '{result['person_name']}' with {result['imported_images']} image(s).",
    }


@app.post("/people/{name}")
async def add_person(name: str, file: UploadFile = File(...)):
    data = await file.read()
    err = system.gallery.add_person(name, data)
    if err:
        raise HTTPException(400, err)
    return {"ok": True, "message": f"Added photo for '{name}'"}


@app.delete("/people/{name}")
def remove_person(name: str):
    ok = system.gallery.remove_person(name)
    if not ok:
        raise HTTPException(404, f"'{name}' not found in database")
    return {"ok": True, "message": f"Removed '{name}'"}


@app.post("/review/upload")
async def upload_review_video(request: Request, file: UploadFile = File(...)):
    _cleanup_stale_review_uploads()
    suffix = (Path(file.filename or "review.mp4").suffix or ".mp4").lower()
    if suffix not in ALLOWED_REVIEW_VIDEO_EXTENSIONS:
        allowed = ", ".join(sorted(ext.lstrip(".").upper() for ext in ALLOWED_REVIEW_VIDEO_EXTENSIONS))
        raise HTTPException(400, f"Unsupported review video format. Supported formats: {allowed}.")
    upload_id = str(uuid.uuid4())[:8]
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    final_name = f"review_{timestamp}_{upload_id}{suffix}"
    final_path = TMP_REVIEW_DIR / final_name
    part_path = TMP_REVIEW_DIR / f"{final_name}.part"
    bytes_written = 0

    try:
        with part_path.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                if await request.is_disconnected():
                    raise HTTPException(499, "Upload canceled by client.")
                out.write(chunk)
                bytes_written += len(chunk)

        if bytes_written <= 0:
            raise HTTPException(400, "Uploaded video was empty.")

        if await request.is_disconnected():
            raise HTTPException(499, "Upload canceled by client.")

        part_path.replace(final_path)
        _register_pending_review_upload(upload_id, final_path, file.filename or final_name)
        _schedule_pending_review_cleanup(upload_id)
        return {"ok": True, "upload_id": upload_id, "source_file": final_name}

    except BaseException:
        try:
            part_path.unlink(missing_ok=True)
        except Exception:
            pass
        try:
            final_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise
    finally:
        await file.close()


@app.post("/review/start")
def start_review_job(req: ReviewStartRequest):
    pending = _pop_pending_review_upload(req.upload_id)
    if not pending:
        raise HTTPException(404, "Uploaded review file not found or expired.")

    tmp_path = Path(pending["path"])
    if not tmp_path.exists():
        raise HTTPException(404, "Uploaded review file no longer exists.")

    probe = cv2.VideoCapture(str(tmp_path))
    can_open = probe.isOpened()
    probe.release()
    if not can_open:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise HTTPException(400, f"Unsupported or unreadable review video format for processing: {tmp_path.suffix.lower()}")

    job_id = req.upload_id
    _review_jobs[job_id] = {
        "status": "processing",
        "events": [],
        "annotated_frames": [],
        "progress": 0,
        "total": 0,
        "source_file": tmp_path.name,
        "tmp_path": str(tmp_path),
        "last_poll_at": time.time(),
        "cancel_event": threading.Event(),
    }
    threading.Thread(target=_run_review, args=(job_id, tmp_path), daemon=True).start()
    return {"ok": True, "job_id": job_id}


@app.post("/review")
async def start_review(request: Request, file: UploadFile = File(...)):
    upload = await upload_review_video(request, file)
    return start_review_job(ReviewStartRequest(upload_id=upload["upload_id"]))


@app.get("/review/{job_id}")
def review_status(job_id: str):
    job = _review_jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    job["last_poll_at"] = time.time()
    return {
        "status": job["status"],
        "progress": job["progress"],
        "total": job["total"],
        "events": job["events"],
        "fps": job.get("fps", 25),
        "skip": job.get("skip", 5),
        "frame_count": len(job["annotated_frames"]),
    }


@app.get("/review/{job_id}/video")
def review_video(job_id: str):
    job = _review_jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")

    def generate():
        for jpeg in job["annotated_frames"]:
            yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpeg + b"\r\n"
            time.sleep(0.04)

    return StreamingResponse(generate(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/review/{job_id}/frame/{frame_idx}")
def review_frame(job_id: str, frame_idx: int):
    job = _review_jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    frames = job["annotated_frames"]
    if frame_idx < 0 or frame_idx >= len(frames):
        raise HTTPException(404, "Frame index out of range")
    return Response(content=frames[frame_idx], media_type="image/jpeg")


@app.get("/review/{job_id}/source")
def review_source(job_id: str):
    job = _review_jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    src = Path(job.get("tmp_path", ""))
    if not src.exists():
        raise HTTPException(404, "Source video not available")
    # Determine media type from extension for correct browser handling
    ext = src.suffix.lower()
    media_types = {
        ".mp4": "video/mp4", ".m4v": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".avi": "video/x-msvideo",
        ".mkv": "video/x-matroska",
    }
    media_type = media_types.get(ext, "video/mp4")
    return FileResponse(str(src), media_type=media_type)

@app.get("/")
def root():
    return FileResponse(BASE_DIR / "templates" / "dashboard.html")


@app.get("/dashboard")
def dashboard():
    return FileResponse(BASE_DIR / "templates" / "dashboard.html")


@app.get("/camera_status")
def camera_status():
    statuses = _get_camera_status_snapshot()
    return {
        "ok": True,
        "workers_started": _camera_threads_started,
        "total": len(statuses),
        "active": sum(1 for s in statuses if s.get("active")),
        "failed": sum(1 for s in statuses if s.get("state") == "failed"),
        "running_threads": sum(1 for t in _camera_threads.values() if t and t.is_alive()),
        "cameras": statuses,
    }


@app.post("/start_cameras")
def start_cameras():
    status = start_camera_workers()
    if status["already_running"]:
        message = f"Camera workers already running. {status['active']}/{status['total']} camera(s) active."
    else:
        message = f"Started camera workers. {status['active']}/{status['total']} camera(s) active right now."
    return {"ok": True, "message": message, **status}


@app.post("/stop_cameras")
def stop_cameras():
    status = stop_camera_workers()
    if status["already_stopped"]:
        message = "Camera workers are already stopped."
    else:
        message = "Stopped camera workers."
    return {"ok": True, "message": message, **status}

# Compatibility endpoints for existing frontend
@app.get("/health")
def health() -> dict:
    return {"ok": True, "backend": "backend_V2"}


@app.get("/info")
def info() -> dict:
    identities = 0
    images = 0
    if DB_PATH.exists():
        for p in DB_PATH.iterdir():
            if p.is_dir():
                identities += 1
                for f in p.rglob("*"):
                    if f.is_file() and _is_image_file(f):
                        images += 1

    try:
        import insightface  # type: ignore
        insightface_ver = getattr(insightface, "__version__", "unknown")
    except Exception:
        insightface_ver = "not installed"

    try:
        numpy_ver = np.__version__
    except Exception:
        numpy_ver = "unknown"

    try:
        cv2_ver = cv2.__version__
    except Exception:
        cv2_ver = "unknown"

    provider = getattr(system, "_provider", "unknown")
    ctx_id = 0 if provider in ("tensorrt", "cuda") else -1

    return {
        "runtime": {
            "python": sys.version.split()[0],
            "platform": sys.platform,
        },
        "versions": {
            "insightface": insightface_ver,
            "opencv": cv2_ver,
            "numpy": numpy_ver,
        },
        "models": {
            "detector": "insightface.app.FaceAnalysis(name='buffalo_l')",
            "recognizer": "insightface.app.FaceAnalysis(name='buffalo_l')",
            "det_size": f"{DET_SIZE[0]}x{DET_SIZE[1]}",
            "threshold": DEFAULT_THRESHOLD,
            "skip_frames": SKIP,
            "ctx_id": ctx_id,
        },
        "database": {
            "path": str(DB_PATH),
            "identities": identities,
            "images": images,
        },
    }


@app.post("/recognize_frame", response_model=RecognizeResponse)
async def recognize_frame(file: UploadFile = File(...)) -> RecognizeResponse:
    image_bytes = await file.read()
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "Could not decode image bytes.")

    results = system.process_video_frame(img, threshold=DEFAULT_THRESHOLD)
    faces_out = [
        FaceResult(
            box=(int(box[0]), int(box[1]), int(box[2]), int(box[3])),
            name=str(name),
            confidence=float(score),
        )
        for box, name, score in results
    ]
    return RecognizeResponse(faces=faces_out, num_faces=len(faces_out))


@app.post("/recognition/enable")
def enable_recognition_drawing():
    global _draw_recognition_enabled
    _draw_recognition_enabled = True
    return {"ok": True, "drawing": True}


@app.post("/recognition/disable")
def disable_recognition_drawing():
    global _draw_recognition_enabled
    _draw_recognition_enabled = False
    return {"ok": True, "drawing": False}


@app.get("/recognition/results/{camera_id}", response_model=RecognizeResponse)
def recognition_results(camera_id: int) -> RecognizeResponse:
    """Return the latest recognition results already computed by the camera worker.

    This does NOT re-run inference - it simply returns the cached results from
    the background inference loop.  This is much faster and avoids the double-
    inference bottleneck that caused lag when the Electron app polled
    /recognize_frame every 450ms.
    """
    cam_ids = {c["id"] for c in CAMERAS}
    if camera_id not in cam_ids:
        raise HTTPException(404, "Camera not found")
    results = system.get_results(camera_id)
    faces_out = [
        FaceResult(
            box=(int(box[0]), int(box[1]), int(box[2]), int(box[3])),
            name=str(name),
            confidence=float(score),
        )
        for box, name, score in results
    ]
    return RecognizeResponse(faces=faces_out, num_faces=len(faces_out))


@app.post("/reload_gallery")
def reload_gallery() -> dict:
    """Re-scan the database folder and rebuild in-memory embeddings.

    Call this after manually adding or deleting person folders via the file
    system so that recognition immediately reflects the new state of the
    database without restarting the backend.
    """
    system.gallery.reload()
    return {"ok": True, "faces": len(system.gallery.names)}


@app.post("/import_dataset")
def import_dataset(req: ImportRequest) -> dict:
    imported = _copy_dataset(Path(req.folder_path).expanduser().resolve(), DB_PATH)
    system.gallery.reload()
    return {
        "ok": True,
        "imported_images": imported,
        "database_path": str(DB_PATH),
    }


def _review_job_watchdog() -> None:
    while True:
        now = time.time()
        for job_id, job in list(_review_jobs.items()):
            if job.get("status") != "processing":
                continue
            last_poll = float(job.get("last_poll_at") or 0)
            cancel_event = job.get("cancel_event")
            if cancel_event and (now - last_poll) > REVIEW_JOB_STALE_SECONDS:
                cancel_event.set()
        time.sleep(REVIEW_JOB_WATCHDOG_INTERVAL_SECONDS)


threading.Thread(target=_review_job_watchdog, daemon=True).start()


def _run_review(job_id: str, video_path: Path):
    job = _review_jobs[job_id]
    tmp = Path(video_path)
    cancel_event = job.get("cancel_event")

    cap = cv2.VideoCapture(str(tmp))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    job["total"] = total

    frame_idx = 0
    skip = max(1, int(fps // 5))
    job["fps"] = fps
    job["skip"] = skip
    seen: dict[str, float] = {}
    canceled = False

    while True:
        if cancel_event and cancel_event.is_set():
            canceled = True
            break
        ret, frame = cap.read()
        if not ret:
            break
        frame_idx += 1
        job["progress"] = frame_idx
        if frame_idx % skip != 0:
            continue

        timestamp_sec = frame_idx / fps
        results = system.process_video_frame(frame, threshold=DEFAULT_THRESHOLD)
        for box, name, score in results:
            if name == "Unknown":
                continue
            if name not in seen or (timestamp_sec - seen[name]) > 5:
                job["events"].append({
                    "timestamp_sec": round(timestamp_sec, 1),
                    "timestamp_fmt": _fmt_time(timestamp_sec),
                    "name": name,
                    "score": round(score, 2),
                })
                seen[name] = timestamp_sec

        _draw_results(frame, results)
        _, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 65])
        job["annotated_frames"].append(buf.tobytes())

    cap.release()
    if canceled:
        # Only delete the file on cancel; keep it for audio playback when done
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
    job["status"] = "canceled" if canceled else "done"
    if canceled:
        print(f"[Review {job_id}] Canceled - dashboard stopped polling; temporary video deleted")
    else:
        print(f"[Review {job_id}] Done - {len(job['events'])} recognition event(s); source kept for audio")


def _draw_results(frame, results):
    for box, name, score in results:
        x1, y1, x2, y2 = int(box[0]), int(box[1]), int(box[2]), int(box[3])
        color = (0, 255, 0) if name != "Unknown" else (0, 0, 255)
        cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
        cv2.putText(frame, f"{name} {score:.2f}", (x1, y1 - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2)


def _fmt_time(seconds: float) -> str:
    seconds = max(0.0, float(seconds))
    mins = int(seconds // 60)
    secs = int(seconds % 60)
    return f"{mins:02d}:{secs:02d}"
