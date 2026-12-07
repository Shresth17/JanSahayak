"""CLI entrypoint to run the JanSahayak FastAPI server."""

from __future__ import annotations

import uvicorn

from jansahayak.config import get_settings


def main() -> None:
    settings = get_settings()
    uvicorn.run(
        "jansahayak.api.app:get_app",
        factory=True,
        host=settings.host,
        port=settings.port,
        reload=settings.app_env == "dev",
    )


if __name__ == "__main__":
    main()
