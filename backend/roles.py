"""File-backed companion cards. Read the selected Markdown again for each question."""
import re
from pathlib import Path

from fastapi import HTTPException

from .models import CompanionPersona

DEFAULT_ROLE = "肥宅鱼"
SECTIONS = {"身份与外形": "appearance", "你是谁": "appearance", "性格与兴趣": "personality",
            "性格": "personality", "说话方式": "style", "说话风格": "style", "说话的味道": "style"}


class FilePersona(CompanionPersona):
    # Local Markdown sections can be longer than temporary edits from the form.
    name: str
    appearance: str = ""
    personality: str = ""
    style: str = ""
    notes: str = ""


def role_files(directory: Path) -> dict[str, Path]:
    return {path.stem: path for path in sorted(directory.glob("*.md"))
            if not path.name.startswith(".") and path.stem.casefold() != "readme"
            and not path.is_symlink() and path.is_file()}


def read_card(path: Path) -> FilePersona:
    body = path.read_text(encoding="utf-8-sig")
    if not body.strip():
        raise ValueError("角色卡为空")
    parts: dict[str, list[str]] = {field: [] for field in ("appearance", "personality", "style", "notes")}
    section = "notes"
    fence = ""
    lines = body.strip().splitlines()
    if lines[0].startswith("# "):
        lines = lines[1:]  # The filename supplies the role name, even after copying or renaming.
    for line in lines:
        # Headings inside a fenced example are literal card text.
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if marker and not fence:
            fence = marker[1]
        elif fence and line.strip().startswith(fence) and not line.strip().strip(fence[0]):
            fence = ""
        elif not fence and line.startswith("## "):
            title = re.sub(r"^[一二三四五六七八九十\d]+[、.．]\s*", "", line[3:].strip())
            section = SECTIONS.get(title, "notes")
            parts[section].append("")
            if section != "notes":
                continue
        parts[section].append(line)
    return FilePersona(name=path.stem, **{key: "\n".join(lines).strip() for key, lines in parts.items()})


def selected_persona(roles_dir, role):
    path = role_files(roles_dir).get(role.name)
    if not path:
        raise HTTPException(404, "这张角色卡已移走或更名，请重新打开人设面板选择。")
    try:
        card = read_card(path)
    except (OSError, ValueError):
        raise HTTPException(422, "角色卡无法读取，请检查 Markdown 文件。") from None
    return card.model_copy(update=role.overrides)
