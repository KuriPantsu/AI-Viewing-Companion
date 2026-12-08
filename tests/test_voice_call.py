import asyncio
import json

import httpx
from fastapi.testclient import TestClient

from backend.call_app import create_call_app
from backend.store import Store


def test_standalone_call(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture")
    path = tmp_path / "call.sqlite"
    (tmp_path / "肥宅鱼.md").write_text("## 性格与兴趣\n喜欢冒险。", encoding="utf-8")
    history = [{"user": "我的船叫飞鱼。", "assistant": "听起来很快。"}]

    def model(request):
        sent = json.loads(json.loads(request.content)["messages"][-1]["content"])
        assert sent["history"] == history and sent["persona"]["personality"] == "喜欢冒险。"
        assert set(sent) == {"text", "persona", "history"}
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
            "message": {"content": '{"answer":"飞鱼。","emotion":"happy"}'}}]})

    client = TestClient(create_call_app(path, httpx.MockTransport(model), roles_dir=tmp_path))
    assert client.get("/api/demo").status_code == 404
    assert client.post("/api/call/reply", json={"text": "还记得船名吗？", "history": history}).json() == {
        "answer": "飞鱼。", "emotion": "happy"}
    assert client.post("/api/call/reply", json={"text": "嗯", "history": history * 4}).status_code == 422
    row = Store(path).usage_report()["recent"][0]
    assert (row["operation"], row["status"]) == ("call_reply", "success")


def test_hangup_cancels_inflight_model_request(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture")
    path = tmp_path / "call.sqlite"

    async def disconnect():
        started = asyncio.Event()

        async def model(request):
            started.set()
            await asyncio.Future()

        app = create_call_app(path, httpx.MockTransport(model))
        body = json.dumps({"text": "你好"}).encode()
        sent = False

        async def receive():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body}
            await started.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            pass

        scope = {"type": "http", "asgi": {"version": "3.0"}, "method": "POST", "path": "/api/call/reply",
                 "scheme": "http", "query_string": b"", "headers": [(b"host", b"localhost"),
                 (b"content-type", b"application/json")], "http_version": "1.1", "server": ("localhost", 80)}
        await asyncio.wait_for(app(scope, receive, send), 3)

    asyncio.run(disconnect())
    assert Store(path).usage_report()["recent"][0]["status"] == "cancelled"
