"""Structured JSON logging for the AI service, mirroring the NestJS API's
log shape (timestamp/level/service/environment/requestId/event/message/...)
so operators can correlate log lines across services. Never logs prompts,
completions, or API keys — only ids/status/duration/event metadata.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import time
from typing import Any

SERVICE_NAME = "flowmind-ai"


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created)) + "Z",
            "level": record.levelname.lower(),
            "service": SERVICE_NAME,
            "environment": os.environ.get("ENVIRONMENT", "development"),
            "message": record.getMessage(),
        }
        extra_fields = getattr(record, "fields", None)
        if isinstance(extra_fields, dict):
            payload.update(extra_fields)
        if record.exc_info:
            payload["stack"] = self.formatException(record.exc_info)
        return json.dumps(payload)


def configure_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(logging.INFO)


def log_event(logger: logging.Logger, level: int, message: str, **fields: Any) -> None:
    logger.log(level, message, extra={"fields": fields})
