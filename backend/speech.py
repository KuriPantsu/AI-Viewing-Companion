import asyncio
import io
import shutil
import tempfile
import wave
from pathlib import Path

from .deepseek import ProviderError

MAX_UPLOAD = 8 * 1024 * 1024


async def normalize_audio(data: bytes) -> tuple[bytes, float]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise ProviderError("未找到 FFmpeg，暂时无法转换麦克风录音。", 503)
    if not data or len(data) > MAX_UPLOAD:
        raise ProviderError("录音为空或超过 8 MiB，请缩短录音。", 413)
    with tempfile.TemporaryDirectory(prefix="viewing-audio-") as folder:
        raw, output = Path(folder)/"input", Path(folder)/"speech.wav"
        raw.write_bytes(data)
        process = await asyncio.create_subprocess_exec(ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-protocol_whitelist", "file,pipe", "-i", str(raw), "-vn", "-t", "121", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(output),
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        try:
            await asyncio.wait_for(process.communicate(), timeout=20)
        except (TimeoutError, asyncio.CancelledError):
            if process.returncode is None:
                process.kill()
                await process.wait()
            raise
        if process.returncode or not output.exists():
            raise ProviderError("录音格式无法读取，请重新录音。", 400)
        wav = output.read_bytes()
        with wave.open(io.BytesIO(wav)) as audio:
            duration = audio.getnframes() / audio.getframerate()
        if duration > 120 or duration < 0.15:
            raise ProviderError("录音需在 0.15–120 秒之间。", 400)
        return wav, duration


async def recognize_wav(wav, duration, provider):
    response, usage_id, elapsed = await provider.call("asr", "/v1/tools/asr",
        files={"file": ("speech.wav", wav, "audio/wav")}, units={"duration_ms": round(duration * 1000)})
    payload = response.json()
    if not isinstance(payload.get("text"), str):
        raise ProviderError("DeepSeek ASR 返回的文字字段无效。")
    return payload["text"].strip(), payload.get("duration_ms"), usage_id, elapsed


async def transcribe(data, provider):
    try:
        wav, duration = await normalize_audio(data)
    except TimeoutError:
        raise ProviderError("音频转换超时，请缩短录音。", 408) from None
    text, duration_ms, usage_id, elapsed = await recognize_wav(wav, duration, provider)
    if not text:
        raise ProviderError("没有识别到语音，请重新录音或使用文字输入。", 422)
    if len(text) > 1000:
        raise ProviderError("识别文本过长，请分成较短的问题。", 422)
    return {"text": text, "duration_ms": duration_ms, "usage_id": usage_id, "asr_ms": elapsed}


async def synthesize(text, voice_id, provider):
    chars = sum(2 if '\u3400' <= c <= '\u9fff' else 1 for c in text)
    response, usage_id, elapsed = await provider.call("tts", "/v1/tools/tts",
        json_body={"text": text, "voice_id": voice_id, "format": "wav", "filter_markdown": True}, units={"billing_chars": chars})
    audio = response.content
    if len(audio) < 44 or len(audio) > 16 * 1024 * 1024 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        raise ProviderError("语音合成没有返回有效 WAV，文字回答仍可阅读。")
    return audio, usage_id, elapsed
