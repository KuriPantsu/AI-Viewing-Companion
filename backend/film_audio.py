"""Transcribe movie audio with local Whisper or the DeepSeek speech service."""
import asyncio
import hashlib
import json
import os
import re
import shutil
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException

from .config import ROOT
from .embedded_captions import INPUT
from .speech import recognize_wav

MODELS = ROOT / "data/local/models"
VERSION = "original-audio-v1"
DEEPSEEK_WINDOW = 15
DEEPSEEK_VERSION = f"deepseek-asr-{DEEPSEEK_WINDOW}s-v1"


def models():
    model = Path(os.environ.get("VIEWING_WHISPER_MODEL", MODELS / "ggml-large-v3-turbo.bin")).expanduser()
    vad = MODELS / "ggml-silero-v6.2.0.bin"
    return model, vad


def cache_version():
    paths = list(models())
    for name in ("whisper-cli", "whisper-vad-speech-segments"):
        executable = shutil.which(name)
        if executable:
            paths.append(Path(executable))
    stats = [(str(p.resolve()), p.stat().st_size, p.stat().st_mtime_ns) for p in paths if p.is_file()]
    return VERSION + "-" + hashlib.sha256(repr(stats).encode()).hexdigest()[:16]


async def execute(*args, timeout, error):
    try:
        proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    except FileNotFoundError as exc:
        raise HTTPException(503, f"原声转写缺少 {args[0]}。") from exc
    try:
        output, _ = await asyncio.wait_for(proc.communicate(), timeout)
        if proc.returncode:
            raise HTTPException(422, error)
        return output
    except TimeoutError as exc:
        raise HTTPException(504, "原声转写处理超时，可重新尝试。") from exc
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()


async def voice_intervals(wav, vad):
    output = await execute("whisper-vad-speech-segments", "-vm", str(vad), "-vt", "0.12",
        "--vad-min-speech-duration-ms", "100", "--vad-min-silence-duration-ms", "500",
        "--vad-speech-pad-ms", "200", "-f", str(wav), timeout=90, error="无法检测影片中的人声。")
    # whisper.cpp's speech-segments CLI reports positions in units of 10 ms.
    count = re.search(rb"Detected (\d+) speech segments?", output)
    intervals = [(float(a) / 100, float(b) / 100) for a, b in
                 re.findall(rb"Speech segment \d+: start = ([\d.]+), end = ([\d.]+)", output)]
    if not count or int(count[1]) != len(intervals):
        raise HTTPException(502, "无法读取本机人声检测结果。")
    return intervals


async def audio_stream(movie: Path):
    metadata = json.loads(await execute("ffprobe", "-v", "error", *INPUT, "-select_streams", "a",
        "-show_entries", "stream=index:stream_disposition=default", "-of", "json", str(movie),
        timeout=60, error="无法读取影片音轨。"))
    streams = metadata["streams"]
    if not streams:
        return None
    selected = max(streams, key=lambda s: s.get("disposition", {}).get("default", 0))
    return selected["index"]


async def decode_track(movie, index, folder, segment_seconds):
    # Preserve initial audio delay. Fixed-size PCM packets put cuts exactly on the playback grid.
    await execute("ffmpeg", "-nostdin", "-v", "error", *INPUT, "-copyts", "-start_at_zero", "-i", str(movie),
        "-map", f"0:{index}", "-ac", "1", "-af", "aresample=16000:async=1:first_pts=0,asetnsamples=n=1600:p=0",
        "-ar", "16000", "-c:a", "pcm_s16le", "-f", "segment", "-segment_time", str(segment_seconds),
        "-reset_timestamps", "1", str(folder / "%06d.wav"), timeout=3600, error="影片音轨转换失败。")


async def transcribe_movie(movie: Path, cache: Path):
    stream = await audio_stream(movie)
    if stream is None:
        return {"state": "no_audio", "language": None, "cues": []}
    model, vad = models()
    if not (model.is_file() and vad.is_file()):
        raise HTTPException(503, "本机缺少 Whisper 或人声检测模型，见 README 的原声转写设置。")

    cues, languages = [], {}
    with TemporaryDirectory(dir=cache) as tmp:
        folder = Path(tmp)
        await decode_track(movie, stream, folder, 300)
        offset = 0.
        for wav in sorted(folder.glob("*.wav")):
            with wave.open(str(wav)) as audio:
                duration = audio.getnframes() / audio.getframerate()
            intervals = await voice_intervals(wav, vad) if duration >= .1 else []
            if intervals:
                # Decode contiguous audio to preserve words and context under background music.
                # Use voice activity independently to reject phrases hallucinated over non-speech.
                await execute("whisper-cli", "-m", str(model), "-l", "auto", "-sns", "-oj",
                    "-of", str(folder / "result"), "-f", str(wav), timeout=900, error="本机 Whisper 转写失败。")
                data = json.loads((folder / "result.json").read_bytes())
                for line in data["transcription"]:
                    start = max(0., line["offsets"]["from"] / 1000)
                    end = min(duration, line["offsets"]["to"] / 1000)
                    text = line["text"].strip()
                    if end <= start or not text or not any(min(end, b) - max(start, a) >= .08 for a, b in intervals):
                        continue
                    cues.append({"start": round(offset + start, 3), "end": round(offset + end, 3), "text": text})
                    lang = data["result"]["language"]
                    languages[lang] = languages.get(lang, 0) + end - start
            offset += duration
    return {"state": "speech" if cues else "no_speech",
            "language": max(languages, key=languages.get) if languages else None, "cues": cues}

async def deepseek_movie(movie: Path, parts: Path, provider):
    stream = await audio_stream(movie)
    if stream is None:
        return {"state": "no_audio", "language": None, "cues": [], "engine": "deepseek"}

    async def recognize_part(wav, duration, dest):
        text, _, _, _ = await recognize_wav(wav.read_bytes(), duration, provider)
        temp = dest.with_suffix(".tmp")
        temp.write_text(json.dumps(text, ensure_ascii=False))
        temp.replace(dest)
        return text

    cues = []
    parts.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=parts.parent) as tmp:
        folder = Path(tmp)
        await decode_track(movie, stream, folder, DEEPSEEK_WINDOW)
        offset = 0.
        for wav in sorted(folder.glob("*.wav")):
            with wave.open(str(wav)) as audio:
                duration = audio.getnframes() / audio.getframerate()
            dest = parts / (wav.stem + ".json")
            if dest.exists():
                text = json.loads(dest.read_text())
            else:
                # Finish the single submitted paid request and commit it before releasing the movie lock.
                task = asyncio.create_task(recognize_part(wav, duration, dest))
                try:
                    text = await asyncio.shield(task)
                except asyncio.CancelledError:
                    await task
                    raise
            if text:
                cues.append({"start": round(offset, 3), "end": round(offset + duration, 3), "text": text})
            offset += duration
    return {"state": "speech" if cues else "no_speech", "language": None, "cues": cues, "engine": "deepseek"}
