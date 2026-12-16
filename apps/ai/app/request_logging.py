"""ASGI middleware: assigns/reuses an X-Request-ID (mirrors the NestJS API's
RequestIdMiddleware), echoes it back on the response, records HTTP metrics,
and logs one structured line per request. Never logs headers or bodies —
Authorization/API keys are simply never read here.
"""

from __future__ import annotations

import logging
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from .logging_config import log_event
from .metrics import ai_errors_total, ai_request_duration_seconds, ai_requests_total

logger = logging.getLogger("flowmind.ai.http")

REQUEST_ID_HEADER = "x-request-id"


def _route_label(request: Request) -> str:
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    return path or request.url.path


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        inbound = request.headers.get(REQUEST_ID_HEADER)
        request_id = inbound.strip() if inbound and inbound.strip() else str(uuid.uuid4())
        request.state.request_id = request_id

        start = time.perf_counter()
        response = await call_next(request)
        duration = time.perf_counter() - start

        response.headers["X-Request-ID"] = request_id

        route = _route_label(request)
        status = str(response.status_code)
        labels = {"method": request.method, "route": route, "status": status}
        ai_requests_total.labels(**labels).inc()
        ai_request_duration_seconds.labels(**labels).observe(duration)
        if response.status_code >= 400:
            ai_errors_total.labels(**labels).inc()

        level = logging.ERROR if response.status_code >= 500 else logging.WARNING if response.status_code >= 400 else logging.INFO
        log_event(
            logger,
            level,
            f"{request.method} {request.url.path} {response.status_code} {duration * 1000:.1f}ms",
            requestId=request_id,
            event="http_request",
            method=request.method,
            path=request.url.path,
            statusCode=response.status_code,
            duration=round(duration * 1000, 1),
        )
        return response
