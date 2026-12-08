"""Read the project-only .env on demand; never return credentials to the browser."""
import os
import re
import tempfile
from dataclasses import dataclass, field
from io import StringIO
from pathlib import Path

from dotenv import dotenv_values
from dotenv.parser import parse_stream

ROOT = Path(__file__).resolve().parents[1]


def save_api_key(value: str) -> None:
    """Replace only the project key; a reader sees either the old or the new file."""
    key = value.strip()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,512}", key):
        raise ValueError("API Key 格式不正确。")
    path = ROOT / ".env"
    try:
        original = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        original = ""
    bindings = list(parse_stream(StringIO(original)))
    content = "".join(item.original.string for item in bindings if item.key != "DEEPSEEK_API_KEY")
    if content and not content.endswith("\n"):
        content += "\n"
    content += f"DEEPSEEK_API_KEY={key}\n"
    names = {item.key for item in bindings}
    for name, default in (("DEEPSEEK_MODEL", "deepseek-flash"), ("VIEWING_DAILY_API_CALLS", "0")):
        if name not in names:
            content += f"{name}={default}\n"
    # NamedTemporaryFile creates the replacement with mode 0600 in the same directory.
    temporary = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=ROOT, prefix=".env.", delete=False)
    try:
        with temporary:
            temporary.write(content)
        os.replace(temporary.name, path)
    finally:
        Path(temporary.name).unlink(missing_ok=True)


@dataclass(frozen=True)
class Settings:
    api_key: str = field(repr=False)
    model: str = "deepseek-flash"
    daily_calls: int = 0
    max_summaries: int = 12
    summary_chars: int = 500
    context_chars: int = 6000


def settings() -> Settings:
    values = {**dotenv_values(ROOT / ".env"), **os.environ}
    model = values.get("DEEPSEEK_MODEL", "deepseek-flash")
    if model not in {"deepseek-flash", "deepseek-v4-pro"}:
        model = "deepseek-flash"
    try:
        limit = int(values.get("VIEWING_DAILY_API_CALLS", "0"))
        if limit != 0:
            limit = max(1, min(10000, limit))
    except (TypeError, ValueError):
        limit = 100
    return Settings(api_key=(values.get("DEEPSEEK_API_KEY") or "").strip(), model=model, daily_calls=limit)
