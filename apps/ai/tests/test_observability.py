from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_ready_ok_when_no_dependency_urls_configured(monkeypatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("REDIS_URL", raising=False)
    response = client.get("/ready")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ready"
    assert body["checks"] == {"database": "ok", "redis": "ok"}


def test_ready_returns_503_when_database_unreachable(monkeypatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pass@127.0.0.1:1/db")
    monkeypatch.setenv("REDIS_URL", "")
    response = client.get("/ready")
    assert response.status_code == 503
    assert response.json()["checks"]["database"] == "unavailable"


def test_metrics_endpoint_returns_prometheus_text() -> None:
    # Generate at least one request so the http metrics have a sample.
    client.get("/health")
    response = client.get("/metrics")
    assert response.status_code == 200
    assert "flowmind_ai_requests_total" in response.text
    assert response.headers["content-type"].startswith("text/plain")


def test_request_id_is_generated_and_echoed() -> None:
    response = client.get("/health")
    assert "x-request-id" in response.headers


def test_request_id_is_reused_when_provided() -> None:
    response = client.get("/health", headers={"X-Request-ID": "fixed-id-123"})
    assert response.headers["x-request-id"] == "fixed-id-123"
