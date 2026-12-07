"""Convenience launcher for the JanSahayak Agent FastAPI server."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

import uvicorn
from jansahayak.config import get_settings


def main() -> None:
    settings = get_settings()
    is_dev = settings.app_env == "dev"
    uvicorn.run(
        "jansahayak.api.app:get_app",
        factory=True,
        app_dir=str(SRC),
        host=settings.host,
        port=settings.port,
        reload=is_dev,
        reload_dirs=[str(ROOT)] if is_dev else None,
        reload_includes=["*.py", ".env"] if is_dev else None,
    )


if __name__ == "__main__":
    main()
