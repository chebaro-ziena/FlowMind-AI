from fastapi import FastAPI, Response
from fastapi.responses import JSONResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from .logging_config import configure_logging
from .metrics import registry
from .readiness import check_database, check_redis
from .request_logging import RequestLoggingMiddleware

configure_logging()

app = FastAPI(title="FlowMind AI Service")
app.add_middleware(RequestLoggingMiddleware)


@app.get("/health")
def health() -> dict[str, str]:
    """Pure liveness — process is up. Never checks dependencies (mirrors the API's /health)."""
    return {"status": "ok"}


@app.get("/ready")
def ready() -> Response:
    """Checks Postgres/Redis reachability; 503 if either is unreachable."""
    checks = {
        "database": "ok" if check_database() else "unavailable",
        "redis": "ok" if check_redis() else "unavailable",
    }
    if all(value == "ok" for value in checks.values()):
        return JSONResponse({"status": "ready", "checks": checks})
    return JSONResponse({"status": "not_ready", "checks": checks}, status_code=503)


@app.get("/metrics")
def metrics() -> Response:
    return Response(content=generate_latest(registry), media_type=CONTENT_TYPE_LATEST)
