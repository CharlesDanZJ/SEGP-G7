# SEGP-G7 — Facial Recognition System

A real-time facial recognition system that matches faces from live webcam feeds or uploaded media against a database of known individuals. Built with InsightFace (buffalo_l) for state-of-the-art face detection and recognition.

## Features

- **Live Camera Recognition** — Real-time face detection and identification from one or more webcams
- **Video Review** — Upload recorded footage and scan for known individuals with a timestamped timeline
- **Image Upload** — Analyse a single image for face matches
- **Gallery Management** — Add and remove people from the face database via folder import
- **Web Dashboard** — Browser-based admin interface for managing cameras, people, and reviewing footage
- **Electron Frontend** — Desktop application with a polished UI

## How It Works

The system uses **InsightFace's buffalo_l** model bundle which contains:
- **SCRFD** — Detects face locations and landmarks in each frame
- **ArcFace (ResNet100)** — Converts each detected face into a 512-dimensional embedding vector

These embeddings are compared against a gallery of known faces using cosine similarity. A match above the configured threshold (default 0.4) identifies the person; otherwise they are labelled "Unknown".

## Project Structure

```
SEGP-G7/
├── Run Dashboard.bat          # One-click launcher for the web dashboard (Windows)
├── Run Frontend.bat           # One-click launcher for the Electron app (Windows)
├── .gitignore
├── README.md
└── program/
    ├── backend_V2/            # Python backend (FastAPI + InsightFace)
    │   ├── api.py             # FastAPI app with all endpoints
    │   ├── face_system.py     # Core inference engine (detection + recognition)
    │   ├── gallery.py         # Face database management
    │   ├── main.py            # Standalone OpenCV GUI (for local testing)
    │   ├── run_api.py         # CLI entry point for the API server
    │   ├── utils.py           # Helper functions
    │   ├── config.json        # Camera and detection settings
    │   ├── requirements.txt   # Python dependencies
    │   ├── test_face_recognition.py   # Unit tests for core logic
    │   ├── test_api_uploads.py        # Unit tests for upload endpoints
    │   ├── database/          # Face image database (folder per person)
    │   ├── static/            # Dashboard CSS and JS
    │   └── templates/         # Dashboard HTML
    └── frontend/
        └── electron/          # Electron desktop app
            ├── src/
            │   ├── main/      # Electron main process
            │   ├── renderer/  # UI pages (home, live, upload, import, info)
            │   └── shared/    # Shared utilities
            └── package.json
```

## Prerequisites

- **Python 3.9.13**
- **Node.js 24+** (only needed for the Electron frontend)
- **NVIDIA GPU with CUDA 12+** (recommended for real-time performance)
- **Microsoft C++ Build Tools** (required to install InsightFace on Windows)

### GPU Setup

1. Verify CUDA is installed: `nvcc --version` (should show 12.4+)
2. If not installed, download the CUDA Toolkit from: https://developer.nvidia.com/cuda-12-4-0-download-archive
3. Download cuDNN from: https://developer.nvidia.com/cudnn-downloads?target_os=Windows&target_arch=x86_64&target_version=Agnostic&cuda_version=12
4. Unzip cuDNN and copy the files into the corresponding folders in your CUDA installation directory

## Installation

### Backend Setup

```bash
cd program/backend_V2

# Create a virtual environment (first time only)
py -3.9 -m venv .venv

# Activate the virtual environment
# Windows PowerShell:
.\.venv\Scripts\activate
# Linux/Mac:
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

> **Note:** If `insightface` fails to build, install [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/), select "Desktop development with C++", restart your PC, and try again.

> **Note:** If you get a PowerShell execution policy error, run:
> `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser`

### Frontend Setup (optional)

```bash
cd program/frontend/electron
npm install
```

## Running the System

### Option 1: Web Dashboard

```bash
cd program/backend_V2
.\.venv\Scripts\activate
python run_api.py --host 0.0.0.0 --port 8000
```

Then open http://localhost:8000 in your browser.

Or simply double-click **`Run Dashboard.bat`** from the project root.

### Option 2: Electron Desktop App

```bash
cd program/frontend/electron

# Set the path to your backend Python (adjust to your actual path)
$env:BACKEND_PYTHON="C:\Users\User\PATH\TO\SEGP-G7\program\backend_V2\.venv\Scripts\python.exe"

npm start
```

Or simply double-click **`Run Frontend.bat`** from the project root.

### Option 3: Standalone OpenCV GUI (for testing)

```bash
cd program/backend_V2
.\.venv\Scripts\activate
python main.py
```

Press **Q** to quit.

## Running the Tests

The backend ships with a pytest suite that covers the core face recognition logic, the gallery database, and every upload-related API endpoint. The InsightFace model is mocked during testing, so the suite runs in under a second on any machine — no GPU, model download, or camera required.

### Test Setup

```bash
cd program/backend_V2
.\.venv\Scripts\activate

# Install test dependencies (first time only)
pip install pytest pytest-html pytest-cov httpx
```

- **pytest** — the test runner itself
- **pytest-html** — produces a self-contained HTML report
- **pytest-cov** — produces a code coverage report
- **httpx** — required by FastAPI's `TestClient` for the API endpoint tests

### Quick Run

To simply check that everything passes:

```bash
pytest -v
```

Pytest auto-discovers any file starting with `test_`, so this runs both `test_face_recognition.py` and `test_api_uploads.py`. You should see roughly 60 tests, all passing, in well under a second.

### Run a Specific Test File

```bash
pytest test_face_recognition.py -v     # core logic + gallery + matching
pytest test_api_uploads.py -v          # API endpoints + upload features
```

### Generate an HTML Test Report

```bash
pytest -v --html=report.html --self-contained-html
```

This produces a single `report.html` file you can open in any browser. The `--self-contained-html` flag inlines all CSS and JS so the report is a single shareable file — useful for attaching as an appendix in a project report.

### Generate a Code Coverage Report

```bash
pytest --cov=utils --cov=gallery --cov=api --cov-report=html --cov-report=term
```

This prints a per-file coverage summary in the terminal and creates an `htmlcov/` folder containing an `index.html` with line-by-line green/red highlighting of covered code.

### Generate Both Reports at Once

```bash
pytest -v --html=report.html --self-contained-html --cov=utils --cov=gallery --cov=api --cov-report=html --cov-report=term
```

After running this command you will have:

- `report.html` — every test case with outcome and duration
- `htmlcov/index.html` — line-level coverage of the source code

### What the Tests Cover

| Test File | Test Class | Feature Tested |
|---|---|---|
| `test_face_recognition.py` | `TestCosineSimilarity` | Similarity metric correctness |
| `test_face_recognition.py` | `TestCropFace` | Bounding-box cropping |
| `test_face_recognition.py` | `TestGallery` | Face database management |
| `test_face_recognition.py` | `TestFaceMatching` | Threshold-based identification |
| `test_api_uploads.py` | `TestSystemEndpoints` | Health & info endpoints |
| `test_api_uploads.py` | `TestImageUpload` | Image upload + recognition |
| `test_api_uploads.py` | `TestVideoUpload` | Video upload validation |
| `test_api_uploads.py` | `TestPersonFolderUpload` | Bulk person import |
| `test_api_uploads.py` | `TestPeopleCrud` | Add / list / remove person |
| `test_api_uploads.py` | `TestUploadHelpers` | Internal helper functions |

## Setting Up the Face Database

Create a folder for each person inside `program/backend_V2/database/`:

```
database/
├── Alice/
│   ├── photo1.jpg
│   ├── photo2.jpg
│   └── photo3.jpg
├── Bob/
│   ├── img1.jpg
│   └── img2.png
```

- Supported formats: JPG, PNG, WEBP
- Recommended: 5–20 images per person for best accuracy
- You can also import folders through the dashboard or Electron UI

## Configuration

Edit `program/backend_V2/config.json`:

```json
{
  "cameras": [
    { "id": 0, "name": "CAM 1", "source": 0 },
    { "id": 1, "name": "CAM 2", "source": 1 }
  ],
  "det_size": [640, 640],
  "skip_frames": 2,
  "db_path": "./database"
}
```

- **cameras** — List of camera sources (integer for USB webcams, RTSP URL for IP cameras)
- **det_size** — Detection resolution (640×640 for accuracy, 320×320 for speed)
- **skip_frames** — Run inference every Nth frame (2 is a good balance)
- **db_path** — Path to the face image database

## Tech Stack

- **InsightFace 0.7.3** — Face detection (SCRFD) and recognition (ArcFace)
- **ONNX Runtime GPU** — Model inference with CUDA/TensorRT acceleration
- **FastAPI** — REST API backend
- **OpenCV** — Video capture, image processing, and frame encoding
- **Electron** — Cross-platform desktop frontend
- **NumPy** — Embedding computation and cosine similarity
- **pytest** — Unit and integration testing

## Troubleshooting

| Problem | Solution |
|---|---|
| `cv2.imshow` error about GTK/HighGUI | `pip uninstall opencv-python && pip install opencv-python` |
| `CPUExecutionProvider` only (no GPU) | `pip uninstall onnxruntime && pip install onnxruntime-gpu` |
| InsightFace build fails | Install Microsoft C++ Build Tools with "Desktop development with C++" |
| PowerShell won't activate venv | `Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser` |
| `pytest` not recognised | Activate the venv first, then `pip install pytest pytest-html pytest-cov httpx` |
