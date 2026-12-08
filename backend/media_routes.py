import asyncio
import errno
import hashlib
import json
import re
import shutil
from contextlib import aclosing
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from .bilibili import file_lock, import_events, import_video, MEDIA_KEY
from .embedded_captions import extract, VERSION
from .film_audio import DEEPSEEK_VERSION, cache_version, deepseek_movie, transcribe_movie

Analysis = Literal["captions", "transcript"]
Engine = Literal["whisper", "deepseek"]


class OpenVideo(BaseModel):
    url: str = Field(min_length=1, max_length=4096)


def media_router(root: Path, provider):
    router = APIRouter()
    movies, captions = root / "bilibili", root / "embedded-captions"
    workers = asyncio.Semaphore(2)

    def saved_movie(key):
        if not re.fullmatch(MEDIA_KEY, key):
            raise HTTPException(404, "找不到这个视频。")
        folder = movies / key
        if not (folder / "video.mp4").is_file() or not (folder / "source.json").is_file():
            raise HTTPException(404, "视频还未缓存，请重新打开链接。")
        return folder

    async def cached_analysis(movie, identity, analysis, engine):
        captions.mkdir(parents=True, exist_ok=True)
        version = VERSION
        if analysis == "transcript":
            version = DEEPSEEK_VERSION if engine == "deepseek" else cache_version()
        file = captions / f"{version}-{identity}.json"
        async with file_lock(file.with_suffix(".lock")):
            if file.is_file():
                return json.loads(file.read_text())
            async with workers:
                if analysis == "captions":
                    result = await extract(movie, captions)
                elif engine == "deepseek":
                    result = await deepseek_movie(movie, file.with_suffix(".parts"), provider)
                else:
                    result = await transcribe_movie(movie, captions)
            temp = file.with_suffix(".tmp")
            temp.write_text(json.dumps(result, ensure_ascii=False))
            temp.replace(file)
            return result

    async def scan(request, movie, digest, analysis, engine):
        task = asyncio.create_task(cached_analysis(movie, digest, analysis, engine))
        try:
            while not task.done():
                await asyncio.wait([task], timeout=1)
                if not task.done() and await request.is_disconnected():
                    raise HTTPException(499, "识别已取消。")
            return task.result()
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    @router.post("/api/bilibili/open")
    async def open_bili(body: OpenVideo, request: Request):
        if "application/x-ndjson" not in request.headers.get("accept", ""):
            return await import_video(body.url, movies)

        async def download_stream():
            try:
                async with aclosing(import_events(body.url, movies)) as events:
                    async for event in events:
                        yield json.dumps(event, ensure_ascii=False) + "\n"
            except HTTPException as exc:
                yield json.dumps({"type": "error", "detail": exc.detail}, ensure_ascii=False) + "\n"

        return StreamingResponse(download_stream(), media_type="application/x-ndjson",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    @router.get("/api/bilibili/{key}/video.mp4")
    def media(key: str):
        return FileResponse(saved_movie(key) / "video.mp4", media_type="video/mp4")

    @router.post("/api/bilibili/{key}/{analysis}")
    async def bili_analysis(key: str, analysis: Analysis, request: Request, engine: Engine = "whisper"):
        folder = saved_movie(key)
        identity = json.loads((folder / "source.json").read_text())["sha256"]
        return await scan(request, folder / "video.mp4", identity, analysis, engine)

    @router.post("/api/media/{analysis}")
    async def local_analysis(analysis: Analysis, request: Request, engine: Engine = "whisper"):
        captions.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=captions) as tmp:
            movie = Path(tmp) / "input"
            digest = hashlib.sha256()
            length = request.headers.get("content-length", "")
            if length.isdecimal() and int(length) > shutil.disk_usage(tmp).free:
                raise HTTPException(507, "本机磁盘空间不足，无法暂存这个视频。")
            try:
                with movie.open("wb") as out:
                    async for chunk in request.stream():
                        digest.update(chunk)
                        out.write(chunk)
            except OSError as exc:
                if exc.errno == errno.ENOSPC:
                    raise HTTPException(507, "本机磁盘空间不足，无法暂存这个视频。") from exc
                raise
            return await scan(request, movie, digest.hexdigest(), analysis, engine)

    return router
