"""Prometheus metrics registry for the AI service. Labels are kept
low-cardinality (route pattern, method, status, small `kind` enum) — never
request ids, user ids, or org ids.
"""

from __future__ import annotations

from prometheus_client import CollectorRegistry, Counter, Histogram

registry = CollectorRegistry()

DURATION_BUCKETS = (0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)

ai_requests_total = Counter(
    "flowmind_ai_requests_total",
    "Total AI service HTTP requests",
    ["method", "route", "status"],
    registry=registry,
)

ai_request_duration_seconds = Histogram(
    "flowmind_ai_request_duration_seconds",
    "AI service HTTP request duration in seconds",
    ["method", "route", "status"],
    buckets=DURATION_BUCKETS,
    registry=registry,
)

ai_errors_total = Counter(
    "flowmind_ai_errors_total",
    "Total AI service requests that resulted in a 4xx/5xx status",
    ["method", "route", "status"],
    registry=registry,
)

# Distinguishes RAG-style requests (retrieval-augmented) from plain
# completion requests once the AI service grows real RAG endpoints; `kind`
# stays a small fixed enum, never a free-form label.
ai_rag_requests_total = Counter(
    "flowmind_ai_rag_requests_total",
    "Total retrieval-augmented (RAG) requests handled",
    ["status"],
    registry=registry,
)
