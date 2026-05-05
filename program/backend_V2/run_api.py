"""Entry point for starting the backend_V2 FastAPI backend."""

import argparse
import uvicorn
import api


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--with-cameras", action="store_true")
    args = ap.parse_args()

    if args.with_cameras:
        api.start_camera_workers()

    uvicorn.run(api.app, host=args.host, port=args.port, reload=False, log_level="info")


if __name__ == "__main__":
    main()