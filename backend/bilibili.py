"""Import a public Bilibili BV page as a seekable, same-origin MP4."""
import asyncio
import fcntl
import hashlib
import json
import re
from contextlib import aclosing, asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlencode, urlsplit

from fastapi import HTTPException

BV = r"BV[0-9A-Za-z]{10}"
MEDIA_KEY = rf"{BV}-p[1-9][0-9]{{0,3}}"
API = "https://api.bilibili.com"
MAX_BYTES = 2 * 1024**3


def video_page(value: str) -> tuple[str, int]:
    value = value.strip()
    if re.fullmatch(BV, value):
        return value, 1
    url = urlsplit(value)
    match = re.fullmatch(rf"/video/({BV})/?", url.path)
    if (url.scheme not in ("http", "https") or url.netloc.lower() not in
            ("www.bilibili.com", "bilibili.com", "m.bilibili.com") or not match):
        raise HTTPException(422, "请输入哔哩哔哩的 BV 视频链接或 BV 号。")
    pages = parse_qs(url.query, keep_blank_values=True).get("p", ["1"])
    if len(pages) != 1 or not re.fullmatch(r"[1-9][0-9]{0,3}", pages[0]):
        raise HTTPException(422, "分 P 编号无效。")
    return match[1], int(pages[0])


def cdn_url(value: str) -> str:
    url = urlsplit(value)
    if (url.scheme not in ("http", "https") or not url.netloc.lower().endswith(
            (".bilivideo.com", ".bilivideo.cn", ".bilibili.com", ".akamaized.net"))
            or url.username or url.password):
        raise HTTPException(502, "平台返回了不支持的媒体地址。")
    return url._replace(scheme="https").geturl()


@asynccontextmanager
async def file_lock(path: Path):
    with path.open("a") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                await asyncio.sleep(.2)
        yield


async def fetch(url, destination, limit, *, referer=None):
    # Use the system HTTP client. Check each media redirect before following it.
    for _ in range(5):
        if referer:
            url = cdn_url(url)
        args = ["curl", "-q", "--silent", "--globoff", "--proto", "=https", "--connect-timeout", "15",
                "--max-time", "600" if referer else "30", "--max-filesize", str(limit),
                "--output", str(destination), "--write-out", "%{response_code}\n%{redirect_url}"]
        if referer:
            args.extend(["--referer", referer, "--user-agent", "Mozilla/5.0 (compatible; AI-Viewing-Companion/0.2)"])
        process = await asyncio.create_subprocess_exec(*args, "--", url, stdout=asyncio.subprocess.PIPE)
        try:
            output, _ = await process.communicate()
        except asyncio.CancelledError:
            if process.returncode is None:
                process.kill()
            await process.wait()
            raise
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()
        status, _, redirect = output.decode().partition("\n")
        if process.returncode == 63:
            raise HTTPException(413, "平台返回的文件超过导入上限。")
        if process.returncode:
            raise HTTPException(502, "下载中断，请检查网络后重新打开链接。")
        if referer and status.startswith("3") and redirect:
            url = redirect
            continue
        if status != "200":
            raise HTTPException(502, f"哔哩哔哩暂未提供此资源（HTTP {status}）。")
        return
    raise HTTPException(502, "媒体重定向次数过多。")


async def api_data(endpoint, params, staging):
    destination = staging / "metadata.json"
    await fetch(API + endpoint + "?" + urlencode(params), destination, 4 * 1024**2)
    result = json.loads(destination.read_bytes())
    if result.get("code") != 0:
        raise HTTPException(502, f"哔哩哔哩未提供这个视频（{str(result.get('message', '暂不可用'))[:120]}）。")
    return result["data"]


def file_hash(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


async def enrich_tags(info, bvid, staging):
    if "tags" in info:
        return False
    try:
        rows = await asyncio.wait_for(api_data("/x/tag/archive/tags", {"bvid": bvid}, staging), 5)
        if not isinstance(rows, list):
            return False
        info["tags"] = list(dict.fromkeys(r["tag_name"].strip() for r in rows
            if isinstance(r, dict) and isinstance(r.get("tag_name"), str) and 0 < len(r["tag_name"].strip()) <= 100))[:40]
        return True
    except (HTTPException, OSError, ValueError, KeyError, TimeoutError):
        return False


async def import_events(value: str, root: Path):
    try:
        bvid, page = video_page(value)
    except ValueError:
        raise HTTPException(422, "视频链接无效。") from None
    key = f"{bvid}-p{page}"
    folder = root / key
    folder.mkdir(parents=True, exist_ok=True)
    async with file_lock(folder / "import.lock"):
        meta, movie = folder / "source.json", folder / "video.mp4"
        if meta.is_file() and movie.is_file():
            info = json.loads(meta.read_text())
            with TemporaryDirectory(dir=folder) as tmp:
                staging = Path(tmp)
                if await enrich_tags(info, bvid, staging):
                    updated = staging / "source.json"
                    updated.write_text(json.dumps(info, ensure_ascii=False))
                    updated.replace(meta)
            yield {"type": "ready", "cached": True, "video": info}
            return
        try:
            with TemporaryDirectory(dir=folder) as tmp:
                staging = Path(tmp)
                view = await api_data("/x/web-interface/view", {"bvid": bvid}, staging)
                part = next((p for p in view["pages"] if p["page"] == page), None)
                if part is None:
                    raise HTTPException(422, "这个视频没有所选的分 P。")
                play = await api_data("/x/player/playurl", {"bvid": bvid, "cid": part["cid"],
                    "qn": 64, "fnval": 1, "platform": "html5"}, staging)
                streams = play.get("durl") or []
                if len(streams) != 1 or not str(play.get("format", "")).startswith("mp4"):
                    raise HTTPException(422, "平台未提供可直接导入的公开 MP4。可以打开本地视频文件。")
                stream = streams[0]
                total = int(stream.get("size") or 0)
                if total > MAX_BYTES:
                    raise HTTPException(413, "视频超过本机单次导入上限 2 GiB。")
                title = view["title"] if len(view["pages"]) == 1 else f"{view['title']} · P{page} {part['part']}"
                info = {"key": key, "cid": str(part["cid"]), "title": title, "media_url": f"/api/bilibili/{key}/video.mp4"}
                target = staging / "video.mp4"
                received = 0
                yield {"type": "download", "received": 0, "total": total or None}
                download = asyncio.create_task(fetch(stream["url"], target, MAX_BYTES,
                    referer=f"https://www.bilibili.com/video/{bvid}/"))
                try:
                    while not download.done():
                        await asyncio.wait([download], timeout=.35)
                        if target.exists() and (size := target.stat().st_size) > received:
                            received = size
                            yield {"type": "download", "received": received, "total": total or None}
                    await download
                finally:
                    if not download.done():
                        download.cancel()
                    await asyncio.gather(download, return_exceptions=True)
                size = target.stat().st_size
                if size == 0 or (total and size != total):
                    raise HTTPException(502, "媒体下载不完整，请重新打开链接。")
                info["sha256"] = await asyncio.to_thread(file_hash, target)
                await enrich_tags(info, bvid, staging)
                (staging / "source.json").write_text(json.dumps(info, ensure_ascii=False))
                target.replace(movie)
                (staging / "source.json").replace(meta)
                yield {"type": "ready", "cached": False, "video": info}
        except FileNotFoundError as exc:
            raise HTTPException(503, "导入网络视频需要本机安装 curl。") from exc
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(502, "哔哩哔哩返回的视频资料不完整。") from exc


async def import_video(value: str, root: Path):
    async with aclosing(import_events(value, root)) as events:
        async for event in events:
            if event["type"] == "ready":
                return event["video"]
