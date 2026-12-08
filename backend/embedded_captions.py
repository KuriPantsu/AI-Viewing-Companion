"""Extract timed text tracks or read recurring dialogue lines in the picture locally."""
import asyncio
import hashlib
import html
import json
import os
import shutil
import statistics
import sys
import unicodedata
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException

from .bilibili import file_lock
from .config import ROOT

# Limit FFmpeg to ordinary local media containers, including when probing an uploaded file.
INPUT = ["-protocol_whitelist", "file,pipe", "-format_whitelist", "mov,matroska,webm,avi,flv,mpeg,mpegts,ogg,asf"]
TEXT = {"subrip", "ass", "ssa", "mov_text", "webvtt", "text", "ttml"}
STEP = 0.5
VERSION = "caption-band-v1"


def comparable(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def same_line(a, b):
    a, b = comparable(a), comparable(b)
    return a == b or (min(len(a), len(b)) >= 5 and SequenceMatcher(None, a, b).ratio() >= .84)


def centered_rows(boxes):
    rows = []
    for box in sorted(boxes, key=lambda b: b["y"]):
        if not (.065 < box["y"] < .975 and .009 <= box["height"] <= .10):
            continue
        if rows and abs(box["y"] - rows[-1][0]["y"]) <= min(box["height"], rows[-1][0]["height"]) * .42:
            rows[-1].append(box)
        else:
            rows.append([box])
    out = []
    for row in rows:
        row.sort(key=lambda b: b["x"])
        left, right = row[0]["x"], max(b["x"] + b["width"] for b in row)
        if abs((left + right) / 2 - .5) > .14:
            continue
        text = " ".join(b["text"].strip() for b in row)
        if comparable(text):
            out.append((statistics.median(b["y"] for b in row), statistics.median(b["height"] for b in row), text))
    return out


def screen_cues(frames, duration):
    rows = [centered_rows(frame) for frame in frames]
    # Vote for a recurring baseline. Logos in the corners and most scene text never vote.
    votes = Counter(round(y * 100) for frame in rows for y, _, _ in frame)
    if not votes:
        return []
    band = max(votes, key=lambda n: (votes[n] + votes[n-1] + votes[n+1], votes[n])) / 100
    primary = [(h, t) for frame in rows for y, h, t in frame if abs(y - band) <= .017]
    if len(primary) < 2:
        return []
    height = statistics.median(h for h, _ in primary)
    runs = []
    for index, frame in enumerate(rows):
        candidates = [(y, t) for y, h, t in frame if .45 * height <= h <= 1.9 * height]
        anchors = [y for y, _ in candidates if abs(y - band) <= .017]
        if not anchors:
            continue
        # Keep an adjacent second dialogue line on either side of the baseline.
        text = "\n".join(t for y, t in candidates if min(abs(y - a) for a in anchors) <= height * 1.65)
        start, end = index * STEP, min((index + 1) * STEP, duration)
        if end <= start:
            break
        if runs and runs[-1][1] == start and same_line(runs[-1][2].most_common(1)[0][0], text):
            runs[-1][1] = end
            runs[-1][2][text] += 1
        else:
            runs.append([start, end, Counter([text])])
    return [(start, end, counts.most_common(1)[0][0]) for start, end, counts in runs]


def timestamp(seconds):
    ms = round(seconds * 1000)
    return f"{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02}.{ms%1000:03}"


async def run(*args, timeout=90):
    try:
        process = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    except FileNotFoundError as exc:
        raise HTTPException(503, f"读取字幕需要本机安装 {args[0]}。") from exc
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(), timeout)
        if process.returncode:
            raise HTTPException(422, "无法读取视频或字幕轨，请确认文件完整、编码受支持。")
        return stdout
    except TimeoutError as exc:
        raise HTTPException(504, "本机处理超时，请稍后重试。") from exc
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()


async def reader_binary(cache: Path):
    if sys.platform != "darwin" or not shutil.which("swiftc"):
        raise HTTPException(503, "画面字幕识别需要 macOS Vision 和 Xcode Command Line Tools。")
    source = ROOT / "scripts/read_screen_text.swift"
    binary = cache / ("screen-reader-" + hashlib.sha256(source.read_bytes()).hexdigest()[:16])
    async with file_lock(cache / "compiler.lock"):
        if not binary.exists():
            with TemporaryDirectory(dir=cache) as tmp:
                output = Path(tmp) / "reader"
                await run("swiftc", "-O", "-module-cache-path", str(Path(tmp) / "swift-modules"), str(source), "-o", str(output), timeout=180)
                output.replace(binary)
    return binary


async def read_picture(movie, cache):
    binary = await reader_binary(cache)
    read_fd, write_fd = os.pipe()
    processes = []
    try:
        with os.fdopen(read_fd, "rb") as source, os.fdopen(write_fd, "wb") as sink:
            reader = await asyncio.create_subprocess_exec(str(binary), stdin=source, stdout=asyncio.subprocess.PIPE,
                                                         stderr=asyncio.subprocess.DEVNULL)
            processes.append(reader)
            decoder = await asyncio.create_subprocess_exec("ffmpeg", "-nostdin", "-v", "error", *INPUT, "-i", str(movie),
                "-map", "0:V:0", "-vf", "fps=2:start_time=0,scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic",
                "-c:v", "bmp", "-f", "image2pipe", "-", stdout=sink, stderr=asyncio.subprocess.DEVNULL)
            processes.append(decoder)
        frames = [json.loads(line) async for line in reader.stdout]
        if await reader.wait() or await decoder.wait():
            raise HTTPException(422, "本机未能识别画面文字。仍可使用图文陪看或加载字幕文件。")
        return frames
    finally:
        for process in processes:
            if process.returncode is None:
                process.kill()
        await asyncio.gather(*(process.communicate() for process in processes))


async def extract(movie: Path, cache: Path):
    streams = json.loads(await run("ffprobe", "-v", "error", *INPUT, "-show_streams", "-show_format",
                                   "-of", "json", str(movie)))
    tracks = [s for s in streams["streams"] if s["codec_type"] == "subtitle" and s["codec_name"] in TEXT]
    def preference(track):
        language = track.get("tags", {}).get("language", "").lower()
        return (language.startswith(("zh", "chi", "zho")), track.get("disposition", {}).get("default", 0))
    for track in sorted(tracks, key=preference, reverse=True):
        vtt = (await run("ffmpeg", "-nostdin", "-v", "error", *INPUT, "-i", str(movie), "-map",
                         f"0:{track['index']}", "-f", "webvtt", "-")).decode()
        if "-->" in vtt:
            return {"kind": "track", "vtt": vtt}
    try:
        duration = float(streams["format"].get("duration", 0))
    except (TypeError, ValueError):
        duration = 0
    if not 0 < duration <= 86400:
        raise HTTPException(422, "无法确定视频时长，或时长超过播放器支持的 24 小时。")
    cues = screen_cues(await read_picture(movie, cache), duration)
    if not cues:
        return {"kind": "none", "vtt": ""}
    return {"kind": "ocr", "vtt": "WEBVTT\n\n" + "\n\n".join(f"{timestamp(s)} --> {timestamp(e)}\n{html.escape(t, quote=False)}"
                                                       for s, e, t in cues) + "\n"}
