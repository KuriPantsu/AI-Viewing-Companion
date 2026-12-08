import stat

import pytest
from fastapi.testclient import TestClient

from backend import config
from backend.app import create_app
from backend.call_app import create_call_app


ROUTE = "/api/settings/deepseek-key"


@pytest.fixture
def pages(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ROOT", tmp_path)
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)

    def page(factory, port):
        origin = f"http://127.0.0.1:{port}"
        return TestClient(factory(tmp_path / "test.sqlite3"), base_url=origin,
                          client=("127.0.0.1", 50000), headers={"origin": origin})

    return page(create_app, 8775), page(create_call_app, 8774)


def test_setup_and_replace_across_services(pages, tmp_path):
    viewing, call = pages
    assert not viewing.get("/api/status").json()["api_key_configured"]
    for page, key in ((viewing, "sk-test-first"), (call, "sk-test-replacement")):
        response = page.post(ROUTE, json={"api_key": key})
        assert response.status_code == 200
        assert key not in response.text
        for status in (viewing.get("/api/status"), call.get("/api/call/status")):
            assert status.json()["api_key_configured"]
            assert not status.json()["api_key_from_env"]
            assert key not in status.text
        assert config.settings().api_key == key
    path = tmp_path / ".env"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert "sk-test-first" not in path.read_text()


def test_replacement_preserves_other_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ROOT", tmp_path)
    original = '# demo\nLABEL="line 1\nDEEPSEEK_API_KEY=inside a quoted value"\n'
    path = tmp_path / ".env"
    path.write_text(original + "export DEEPSEEK_API_KEY=old\nDEEPSEEK_API_KEY=duplicate\nVIEWING_DAILY_API_CALLS=30\n")
    config.save_api_key("sk-test-new")
    assert path.read_text() == original + "VIEWING_DAILY_API_CALLS=30\nDEEPSEEK_API_KEY=sk-test-new\nDEEPSEEK_MODEL=deepseek-flash\n"


def test_invalid_key_and_external_configuration(pages, tmp_path, monkeypatch):
    viewing, _ = pages
    for invalid in ("", "sk-test-contains whitespace", "x" * 513, {"value": "sk-test-secret"}):
        response = viewing.post(ROUTE, json={"api_key": invalid})
        assert response.status_code == 422
        assert "sk-test" not in response.text
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-test-external")
    assert viewing.get("/api/status").json()["api_key_from_env"]
    assert viewing.post(ROUTE, json={"api_key": "sk-test-new"}).status_code == 409
    assert not (tmp_path / ".env").exists()


def test_key_requires_local_same_origin_json(pages, tmp_path):
    viewing, _ = pages
    for origin in ("", "http://localhost:8775", "http://127.0.0.1:8774", "https://example.org"):
        assert viewing.post(ROUTE, headers={"origin": origin}, json={"api_key": "sk-test"}).status_code == 403
    assert viewing.post(ROUTE, content="api_key=sk-test", headers={"content-type": "text/plain"}).status_code == 415
    assert not (tmp_path / ".env").exists()


def test_write_failure_keeps_previous_file(pages, tmp_path, monkeypatch):
    viewing, _ = pages
    config.save_api_key("sk-test-previous")

    def fail_replace(*args):
        raise PermissionError

    monkeypatch.setattr(config.os, "replace", fail_replace)
    response = viewing.post(ROUTE, json={"api_key": "sk-test-new"})
    assert response.status_code == 500
    assert "sk-test" not in response.text
    assert config.settings().api_key == "sk-test-previous"
    assert not list(tmp_path.glob(".env.*"))
