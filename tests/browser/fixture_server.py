"""Local-only Stage 3 browser fixture, with synthetic speech and a disposable database."""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import httpx
import uvicorn

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
os.environ["DEEPSEEK_API_KEY"] = "local-browser-test"
os.environ["VIEWING_DAILY_API_CALLS"] = "1000"

from backend.app import create_app
from backend import config
from backend.call_app import create_call_app
from test_stage1 import FakeProvider, wav_bytes

fake = FakeProvider()
fake.tts_audio = wav_bytes(4)


async def respond(request):
    if request.url.path.endswith("/chat/completions"):
        content = json.loads(request.content)["messages"][-1]["content"]
        if isinstance(content, list):
            window = json.loads(content[0]["text"])
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {
                "content": json.dumps({"summary": f"本地测试片段 {window['start']} 到 {window['end']} 秒。"})}}],
                "usage": {}})
        payload = json.loads(content)
        if "history" in payload and "question" in payload:
            choice = ({"action": "chat", "answer": "今天辛苦啦。", "emotion": "happy"}
                      if "累" in payload["question"] else {"action": "lookup", "question": "谁拿走了钥匙？"})
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                "message": {"content": json.dumps(choice)}}], "usage": {}})
        if "history" in payload and "text" in payload:
            answer = {"answer": "嗯，我在听。", "emotion": "happy"}
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                "message": {"content": json.dumps(answer)}}], "usage": {}})
        if "moments" in payload:
            latest = payload["moments"][-1]
            answer = dict(answer=latest["note"], answerability="answerable", emotion="idle",
                          source_ids=[latest["id"]])
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                "message": {"content": json.dumps(answer)}}], "usage": {}})
        if "question" not in payload:
            await asyncio.sleep(0.23)
        if "prior_events" in payload:
            # These indexed test clips contain no events. Progress still advances.
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                "message": {"content": '{"changes":[]}'}}], "usage": {}})
        if "passages" in payload:
            clue = next(p for p in payload["passages"] if "乙" in p["excerpt"])
            answer = dict(answer="乙说自己拿了钥匙。", answerability="answerable", emotion="idle",
                          source_ids=[clue["source_id"]])
            return httpx.Response(200, json={"choices": [{"finish_reason": "stop",
                "message": {"content": json.dumps(answer)}}], "usage": {}})
    return fake.handle(request)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        config.ROOT = Path(folder)
        if "--configure-key" in sys.argv:
            os.environ.pop("DEEPSEEK_API_KEY", None)
        roles = Path(folder) / "roles"
        roles.mkdir()
        (roles / "肥宅鱼.md").write_text("## 身份与外形\n我是测试用的蓝白鲸鱼娘。", encoding="utf-8")
        (roles / "试映员.md").write_text("## 身份与外形\n戴着一条红围巾。\n\n## 观影习惯\n留意配乐。", encoding="utf-8")
        voice_only = "--call" in sys.argv
        factory = create_call_app if voice_only else create_app
        uvicorn.run(factory(Path(folder) / "fixture.sqlite3", httpx.MockTransport(respond), roles_dir=roles),
                    host="127.0.0.1", port=18774 if voice_only else 18773, access_log=False)
