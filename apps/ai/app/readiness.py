"""Cheap TCP-reachability readiness checks for Postgres/Redis, using only
the standard library (no new DB/Redis client dependency — the AI service
doesn't otherwise talk to either yet). A real connect+ping is preferable
once the service actually uses these, but a bounded TCP connect is a
reasonable, dependency-free proxy for "is the dependency reachable".
"""

from __future__ import annotations

import os
import socket
from urllib.parse import urlparse

CONNECT_TIMEOUT_SECONDS = 1.5


def _tcp_reachable(url: str | None) -> bool:
    if not url:
        return True  # not configured — nothing to check, don't fail readiness for it
    parsed = urlparse(url)
    if not parsed.hostname or not parsed.port:
        return True
    try:
        with socket.create_connection((parsed.hostname, parsed.port), timeout=CONNECT_TIMEOUT_SECONDS):
            return True
    except OSError:
        return False


def check_database() -> bool:
    return _tcp_reachable(os.environ.get("DATABASE_URL"))


def check_redis() -> bool:
    return _tcp_reachable(os.environ.get("REDIS_URL"))
