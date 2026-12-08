"""Generate an original, silent 60-second fixture. This is a test film, not AI video."""
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data" / "demo" / "demo.mp4"


def main():
    if not shutil.which("ffmpeg"):
        raise SystemExit("ffmpeg is required to regenerate the fixture; the generated MP4 is included.")
    fonts = [
        Path("/System/Library/Fonts/Supplemental/Songti.ttc"),
        Path("/System/Library/Fonts/STHeiti Light.ttc"),
        Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
    ]
    font = next((path for path in fonts if path.exists()), None)
    if font is None:
        raise SystemExit("No Chinese font found. Add a font path to scripts/generate_demo.py.")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="viewing-demo-") as directory:
        folder = Path(directory)
        filters = [
            "drawbox=x=64:y=52:w=832:h=436:color=0x454e3e:t=1",
            "drawbox=x=76:y=66:w=4:h=30:color=0xc49a6c:t=fill",
            "drawbox=x=64:y=410:w=832:h=1:color=0x454e3e:t=fill",
        ]
        captions = [
            ("同 看 / ORIGINAL TEST STORY", 96, 70, 16, "0xe0c9aa", None),
            ("钥匙去了哪里", "(w-tw)/2", 135, 44, "0xeee9d8", None),
            ("01  房间里，桌面上放着一把钥匙。", "(w-tw)/2", 250, 25, "0xd2d9c4", "lt(t,9)"),
            ("02  甲经过桌边，随后钥匙不见了。", "(w-tw)/2", 245, 25, "0xd2d9c4", "between(t,9,36.999)"),
            ("画面没有出现拿取动作。", "(w-tw)/2", 290, 19, "0x949f87", "between(t,9,36.999)"),
            ("03  乙拿出钥匙：是我拿去开门了。", "(w-tw)/2", 245, 25, "0xd2d9c4", "gte(t,37)"),
            ("先前的猜测，现在有了新的证据。", "(w-tw)/2", 290, 19, "0x949f87", "gte(t,37)"),
            ("一分钟原创测试短片 · 预设剧情 · 无声", 82, 443, 15, "0x949f87", None),
        ]
        for index, (text, x, y, size, color, enable) in enumerate(captions):
            path = folder / f"caption-{index}.txt"
            path.write_text(text, encoding="utf-8")
            value = f"drawtext=fontfile='{font}':textfile='{path}':x={x}:y={y}:fontsize={size}:fontcolor={color}"
            if enable:
                value += f":enable='{enable}'"
            filters.append(value)
        filters.append("drawtext=fontfile='" + str(font) + "':text='%{pts\\:hms}':x=w-tw-82:y=443:fontsize=15:fontcolor=0x949f87")
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi",
            "-i", "color=c=0x262e25:s=960x540:r=24:d=60", "-vf", ",".join(filters),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", "-an", str(OUTPUT),
        ], check=True)
    print(f"Generated {OUTPUT} ({OUTPUT.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
