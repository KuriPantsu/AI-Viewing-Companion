"""Voice-only service. The viewing app mounts the same routes before its film routes."""
import asyncio
import os
import shutil
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import Field, SecretStr, ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import ROOT, save_api_key, settings
from .deepseek import DeepSeek, ProviderError
from .models import Contract, RoleSelection, SpeechRequest
from .roles import DEFAULT_ROLE, selected_persona
from .speech import MAX_UPLOAD, synthesize, transcribe
from .store import Store


class ConversationTurn(Contract):
    user: str = Field(min_length=1, max_length=1000)
    assistant: str | None = Field(default=None, min_length=1, max_length=1000)


class CallRequest(Contract):
    text: str = Field(min_length=1, max_length=1000)
    history: list[ConversationTurn] = Field(default_factory=list, max_length=3)
    role: RoleSelection = Field(default_factory=lambda: RoleSelection(name=DEFAULT_ROLE))


class KeyUpdate(Contract):
    api_key: SecretStr


class SpokenReply(Contract):
    answer: str = Field(min_length=1, max_length=1000)
    emotion: Literal["idle", "happy", "doubtful", "surprised", "sad"] = "idle"


CALL_PROMPT = """你正在和用户打语音电话。persona 是你的角色卡，按其性格和语气用自然的中文回应当前发言。
history 是这通电话最近的对话，只有用户发言的轮次表示对方未听完整回答。无需每轮重新问候。只把用户明确说过的内容当作用户事实；你自己先前的玩笑或猜测要保持为猜测。
通常一两句即可，认真提问时可以详细些。没有接入影片画面或麦克风之外的环境信息。不要编造感知。
直接说能念出口的话。只输出 JSON，字段 answer 为台词，emotion 为 idle、happy、doubtful、surprised 或 sad。"""


async def while_connected(request, operation):
    # The body has already been read. A dropped client can now cancel expensive upstream work.
    async def disconnected():
        while (await request.receive())["type"] != "http.disconnect":
            pass

    work = asyncio.create_task(operation)
    watcher = asyncio.create_task(disconnected())
    try:
        done, _ = await asyncio.wait((work, watcher), return_when=asyncio.FIRST_COMPLETED)
        if work in done:
            return await work
        raise HTTPException(499, "通话请求已取消。")
    finally:
        watcher.cancel()
        work.cancel()
        await asyncio.gather(watcher, work, return_exceptions=True)


def voice_service(provider, roles_dir, *, title="大肥鱼通话"):
    app = FastAPI(title=title, version="0.2.0")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])

    @app.middleware("http")
    async def local_writes(request: Request, call_next):
        if request.method == "POST" and request.url.path == "/api/settings/deepseek-key":
            if (request.url.hostname not in {"127.0.0.1", "localhost"}
                    or not request.client or request.client.host not in {"127.0.0.1", "::1"}
                    or request.headers.get("origin") != f"{request.url.scheme}://{request.url.netloc}"):
                return JSONResponse({"detail": "请从本机同看或通话页面保存。"}, status_code=403)
            if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
                return JSONResponse({"detail": "请求格式不正确。"}, status_code=415)
        if request.method == "POST" and request.headers.get("origin"):
            origin = urlparse(request.headers["origin"])
            if origin.hostname not in {"127.0.0.1", "localhost"}:
                return JSONResponse({"detail": "只接受本地页面的写入请求。"}, status_code=403)
        return await call_next(request)

    @app.exception_handler(ProviderError)
    async def provider_error(request, exc):
        return JSONResponse({"detail": exc.message}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        detail = "请求格式或字段范围不正确。" if request.url.path.startswith("/api/call/") else "请求格式或字段范围不正确，请检查资料文件和播放时间。"
        return JSONResponse({"detail": detail}, status_code=422)

    @app.get("/api/call/status")
    @app.get("/api/status")
    def status():
        config = settings()
        return {"api_key_configured": bool(config.api_key), "api_key_from_env": "DEEPSEEK_API_KEY" in os.environ,
            "model": config.model,
            "ffmpeg_available": bool(shutil.which("ffmpeg")), "daily_call_limit": config.daily_calls,
            "voices": ["stella", "tide"]}

    @app.post("/api/settings/deepseek-key")
    def configure_key(body: KeyUpdate):
        if "DEEPSEEK_API_KEY" in os.environ:
            raise HTTPException(409, "API Key 由启动服务的环境变量管理。")
        try:
            save_api_key(body.api_key.get_secret_value())
        except UnicodeError:
            raise HTTPException(500, "无法更新本机配置文件。") from None
        except ValueError:
            raise HTTPException(422, "API Key 格式不正确。") from None
        except OSError:
            raise HTTPException(500, "无法更新本机配置文件。") from None
        return status()

    @app.post("/api/speech/asr")
    async def asr(request: Request):
        if not settings().api_key:
            raise ProviderError("请先配置 DeepSeek API Key。", 503)
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data) > MAX_UPLOAD:
                raise HTTPException(413, "录音超过 8 MiB，请缩短录音。")
        return await while_connected(request, transcribe(bytes(data), provider))

    @app.post("/api/speech/tts")
    async def tts(body: SpeechRequest, request: Request):
        audio, usage_id, elapsed = await while_connected(request, synthesize(body.text, body.voice_id, provider))
        return Response(audio, media_type="audio/wav", headers={"X-Usage-ID": usage_id, "X-TTS-MS": str(elapsed), "Cache-Control": "no-store"})

    @app.post("/api/call/reply", response_model=SpokenReply)
    async def reply(body: CallRequest, request: Request):
        card = selected_persona(roles_dir, body.role)
        context = {"text": body.text, "history": [turn.model_dump(exclude_none=True) for turn in body.history],
                   "persona": card.model_dump()}
        data, _ = await while_connected(request, provider.json_completion("call_reply", CALL_PROMPT, context))
        try:
            return SpokenReply.model_validate(data)
        except ValidationError:
            raise ProviderError("通话回复格式有误，请再说一次。") from None

    return app


def create_call_app(db_path: Path | None = None, transport=None, *, roles_dir: Path = ROOT / "roles"):
    provider = DeepSeek(Store(db_path or ROOT / "data/local/companion.sqlite3"), transport)
    app = voice_service(provider, roles_dir)
    dist = ROOT / "dist"
    if (dist / "call.html").is_file():
        @app.get("/")
        def home():
            return FileResponse(dist / "call.html")

        app.mount("/", StaticFiles(directory=dist), name="call")
    return app
