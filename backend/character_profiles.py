"""Fetch modest, attributed character profiles for fan viewing."""
import asyncio
import re
import unicodedata
from html import unescape

import httpx

ROSTER = {
    "saki": ("花海咲季", "咲季"),
    "temari": ("月村手毬", "月村手鞠", "手毬", "手鞠"),
    "kotone": ("藤田言音", "藤田琴音", "藤田ことね", "琴音", "言音"),
}
FAN_NAMES = {"gakumas-saki": "咲季", "gakumas-temari": "手毬", "gakumas-kotone": "琴音"}
OFFICIAL = "https://gakuen.idolmaster-official.jp"
BANGUMI = "https://api.bgm.tv"
GENERIC_TAGS = {"动画短片", "搞笑", "二创", "手书", "动画", "同人", "配音", "剪辑", "游戏", "MAD", "AMV"}
HEADERS = {"User-Agent": "AI-Viewing-Companion/0.3 (local character profile lookup)"}


def fan_name(profile):
    return FAN_NAMES.get(profile["id"], profile["name"])


def profile_evidence(profile):
    """Search aliases can come from a different publication than profile facts."""
    if profile["id"] == "gakumas-kotone":
        yield ("-zh", "官方中文投稿标题使用「藤田言音」。", "https://www.bilibili.com/video/BV12ddMBGERY/")
        yield ("-alias", "中文同好会把藤田ことね译作「藤田琴音」，琴音是这条译名的简称。",
               "https://www.bilibili.com/video/BV19z421o7pE/")
        heading = "藤田ことね（日文官网人物档案）"
    elif profile["id"].startswith("gakumas-"):
        heading = profile["name"] + "（日文官网人物档案）"
    else:
        heading = " / ".join(profile["aliases"])
    fields = " · ".join(f"{k}：{v}" for k, v in profile["basics"].items())
    yield ("", profile["work"] + " · " + heading + " · " + fields, profile["source"])


def norm(text):
    return re.sub(r"[\s·・_-]", "", unicodedata.normalize("NFKC", text)).casefold()


def clean(value):
    return unescape(re.sub(r"<[^>]+>", "", value)).strip()


async def official(client, slug, aliases):
    path = "/idol/" if slug == "saki" else f"/idol/{slug}/"
    url = OFFICIAL + path
    page = (await client.get(url)).raise_for_status().text
    pairs = re.findall(r'class="idol-info__data-head"[^>]*>([^<]+)</p>\s*<p class="idol-info__data-text"[^>]*>([^<]+)</p>', page)
    fields = {clean(k): clean(v) for k, v in pairs if clean(k) in {"趣味", "特技", "出身地"}}
    if not fields:
        raise ValueError("Official profile fields unavailable")
    image = re.search(r'<meta property="og:image" content="(https://gakuen\.idolmaster-official\.jp/[^"]+)"', page)
    return dict(id="gakumas-" + slug, name=aliases[0], aliases=list(aliases), work="学园偶像大师",
                basics=fields, source=url, image=image[1] if image else None)


async def bangumi(client, tag, labels):
    """Require both an exact name/alias and independent series evidence before linking."""
    response = await client.post(BANGUMI + "/v0/search/characters", params={"limit": 4},
                                 json={"keyword": tag})
    for item in response.raise_for_status().json().get("data", [])[:4]:
        cid = int(item["id"])
        detail = (await client.get(f"{BANGUMI}/v0/characters/{cid}")).raise_for_status().json()
        aliases = [detail["name"]]
        fields = {}
        for row in detail.get("infobox") or []:
            key, val = row.get("key"), row.get("value")
            if key in {"简体中文名", "别名"}:
                values = val if isinstance(val, list) else [val]
                for entry in values:
                    value = entry.get("v") if isinstance(entry, dict) else entry
                    if isinstance(value, str) and 0 < len(value) < 64:
                        aliases.append(value)
            elif key in {"生日", "职业", "兴趣", "特技", "爱好", "出身地"} and isinstance(val, str):
                fields[key] = val[:100]
        if norm(tag) not in {norm(a) for a in aliases}:
            continue
        credits = (await client.get(f"{BANGUMI}/v0/characters/{cid}/subjects")).raise_for_status().json()
        work = next((name for r in credits for name in (r.get("name_cn"), r.get("name"))
                     if name and len(name) >= 2 and any(norm(name) in norm(label) for label in labels)), None)
        if work:
            return dict(id=f"bgm-{cid}", name=tag, aliases=list(dict.fromkeys(aliases)), work=work,
                        basics=fields, source=f"https://bgm.tv/character/{cid}", image=None)


def candidates(tags, title):
    labels = [title, *tags]
    gakumas = any(any(w in norm(label) for w in ("学园偶像大师", "学園アイドルマスター", "idolmaster", "偶像大师")) for label in labels)
    official_tags = {}
    if gakumas:
        for slug, aliases in ROSTER.items():
            if any(norm(a) == norm(tag) for a in aliases for tag in tags):
                official_tags[slug] = aliases
    found = {a for aliases in official_tags.values() for a in aliases}
    other = [t for t in tags if t not in found and t not in GENERIC_TAGS and
             not re.search(r"活动|大行动|偶像大师|idolmaster|企划|挑战", t, re.I) and 2 <= len(t) <= 18]
    return [("official:" + slug, slug, names) for slug, names in official_tags.items()] + [
        ("search:" + norm(tag) + ":" + norm(title) + ":" + "|".join(sorted(map(norm, tags))), "", (tag,)) for tag in other[:8]]


async def fetch_profile(key, slug, names, labels):
    async with httpx.AsyncClient(headers=HEADERS, timeout=4, follow_redirects=False) as client:
        try:
            profile = await asyncio.wait_for(official(client, slug, names) if slug else
                bangumi(client, names[0], labels), timeout=9)
            art = None
            if profile and profile["image"]:
                try:
                    img = (await client.get(profile["image"])).raise_for_status().content
                    if img.startswith(b"\x89PNG") and len(img) <= 2_500_000:
                        art = img
                except httpx.HTTPError:
                    pass
            return profile, art, True
        except (httpx.HTTPError, ValueError, KeyError, TypeError, TimeoutError):
            return None, None, False
