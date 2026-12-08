"""One character library. Viewing mode and watched intervals bound every read."""
import asyncio
import hashlib
import json
import re
import time
import unicodedata
from typing import Annotated, Literal

from pydantic import Field, ValidationError

from . import character_profiles
from .deepseek import ProviderError
from .models import Contract
from .store import lexical_order

Mode = Literal["story", "fan"]
ViewID = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
FilmID = Annotated[str, Field(pattern=r"^local-[a-f0-9]{64}$")]
Edition = Annotated[str, Field(pattern=r"^(picture-v1|(?:audio1-)?[a-f0-9]{64})$")]


def key(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:32]


class ViewRequest(Contract):
    video_id: FilmID
    source_version: Edition
    title: str = Field(min_length=1, max_length=512)
    bili_key: str | None = Field(default=None, pattern=r"^BV[0-9A-Za-z]{10}-p[1-9][0-9]{0,3}$")
    mode: Literal["auto", "story", "fan"] = "auto"
    series: str = Field(default="", max_length=160)
    season: int = Field(default=1, ge=1, le=999)
    episode: int | None = Field(default=None, ge=1, le=9999)


class Watched(Contract):
    view_id: ViewID
    start: int = Field(ge=0, le=86400, multiple_of=15)


def episode_info(title):
    stem = re.sub(r"\.(mp4|mkv|webm|mov|m4v)$", "", unicodedata.normalize("NFKC", title), flags=re.I)
    digits = "零一二三四五六七八九"
    def episode_number(m):
        prefix, numeral, unit = m.groups()
        if "十" in numeral:
            tens, ones = numeral.split("十", 1)
            value = (digits.index(tens) if tens else 1) * 10 + (digits.index(ones) if ones else 0)
        else:
            value = int("".join(str(digits.index(c)) for c in numeral))
        return prefix + str(value) + unit
    stem = re.sub(r"(第)([一二三四五六七八九]?十[一二三四五六七八九]?|[零一二三四五六七八九]+)([季集话話])", episode_number, stem)
    match = re.search(r"(?:S(?P<s>\d{1,3})[ ._-]*E(?P<e>\d{1,4})|(?:第\s*(?P<cs>\d+)\s*季\s*)?第\s*(?P<ce>\d+)\s*[集话話]|\bEP[ ._-]*(?P<ep>\d{1,4})\b)", stem, re.I)
    if match:
        title = stem[:match.start()].strip(" ·.-_【】[]")
        episode = int(match["e"] or match["ce"] or match["ep"])
        season = int(match["s"] or match["cs"] or 1)
        if title and 0 < season <= 999 and 0 < episode <= 9999:
            return title, season, episode
    return "", 1, None


def classify(title, tags):
    labels = " ".join([title, *tags])
    if re.search(r"二创|二創|手[书書]|同人|改配音|重新配音|鬼畜|整活|出片大行动|MAD[·・ ]*AMV", labels, re.I):
        return "fan", "标题或标签标明了创作形式"
    if episode_info(title)[2] or re.search(r"正片|原片|节选|片段", title):
        return "story", "剧集或原片片段"
    if "动画短片" in tags and "搞笑" in tags:
        return "fan", "动画短片与搞笑标签"
    return "story", "按当前进度认识人物"


class Fact(Contract):
    kind: Literal["称呼", "身份", "关系", "喜好", "口癖", "外观"]
    value: str = Field(min_length=1, max_length=100)
    source: Literal["字幕", "原声", "画面注释", "画面"]
    evidence: str = Field(min_length=1, max_length=160)


class Sighting(Contract):
    person: str | None = None
    appearance: str = Field(min_length=1, max_length=140)
    frame: int | None = Field(default=None, ge=1, le=5)
    facts: list[Fact] = Field(default_factory=list, max_length=6)


def parse_sightings(items):
    sightings = []
    for i, item in enumerate(items[:4] if isinstance(items, list) else []):
        try:
            sightings.append((i, Sighting.model_validate(item)))
        except ValidationError:
            continue
    return sightings


FAN_NOTE_VERSION = 4


def matched_fan_names(sightings, profiles, frame_count):
    # Only a match in the current frames can turn a profile reference into a name.
    matched = {s.person for _, s in sightings if s.frame and s.frame <= frame_count}
    return {p["id"]: character_profiles.fan_name(p) for p, _ in profiles if p["id"] in matched}


def render_fan_names(text, names):
    return re.sub(r"\[\[([^\[\]\n]+)\]\]", lambda m: names.get(m[1], "画面中的角色"), text)


class FanBeat(Contract):
    subject: str | None
    text: str = Field(min_length=1, max_length=400)


class FanRecap(Contract):
    beats: list[FanBeat] = Field(min_length=1, max_length=4)

    def render(self, names):
        sentences = []
        for beat in self.beats:
            subject = names.get(beat.subject, "画面中的角色") if beat.subject else ""
            sentence = subject + render_fan_names(beat.text.strip(), names)
            sentences.append(sentence if sentence.endswith(("。", "！", "？", "”", "」", "…")) else sentence + "。")
        return "".join(sentences)


GUIDE = """
同一请求的当前帧标为视频时间；标有“参考”的图片均是历史资料，绝不能写成本段情节。
人物库里只有本次可见的事实。追番时仅使用已解锁的人名，本段有直接身份对应才加名。不要凭作品常识补姓名。
先辨认人物，再写小记。最终只输出一个对象 {"people":[],"summary":"本段小记","quip":""}。people 最多四个画面中清楚可区分的人物，风景可为空。
每项 {"person":匹配到的候选id或null,"appearance":"可复认的可见特征和位置","frame":清楚拍到此人的当前帧序号从1开始或null,
"facts":[{"kind":"称呼/身份/关系/喜好/口癖/外观","value":"单一新事实","source":"字幕/原声/画面注释/画面","evidence":"字幕或转写逐字引文，画面则写具体依据"}]}。
根据脸、发型、服装标志等综合对照参考，发色或多人同框不能独立确定是谁。已有同一人就复用其id，即使此前没有名字。
要往 facts 新增片内揭露的称呼，须有自报、明确指向的注释或呼唤与回应。图鉴匹配本身不算片中揭名。frame 填一张能复认主体的当前帧序号，遮挡看不清时填 null。
先判断本段是铺垫、包袱落地还是余韵。铺垫、重复上一段的笑点、周边介绍时 quip 留空。有新笑点才填 quip，只围绕有依据的细节，勿把二创行为推广成“她一向这样”。梗的出处不明时别编。story 表示追番，quip 留空。
单独区分谁出镜、台词提到谁、谁说话。没有口型或说话人标注的玩偶静帧本身不能指认发言者。无法确认时小记直接转述对白，无需猜谁在开口。
"""

FAN_GUIDE = """
本次同好小记使用结构化句子代替 summary，输出 {"people":[...],"beats":[{"subject":人物图鉴id或null,"text":"这一个人做了什么"}],"quip":""}。先填 people，再填一至四个 beats。
同好模式里玩偶也可以认作对应的角色。先将本段的脸、眼睛、发饰、衣服等与候选图鉴或已认出的参考帧核对。
previous_matches 如有，是同一个片段上一次辨认到的人物和外观线索。用当前帧复核。它只帮助辨认出镜的人，不能提供台词归属。
写到认出的角色就把她的 id 填进 subject，程序会在句首显示她的常用名，text 从谓语开始。例如 {"subject":"角色id","text":"抱着背包站在门口。"}。people 中须有该 id 和拍到她的当前 frame。appearance 仍写外观。其他已认出的出镜人在句内或 quip 中可用 [[图鉴id]]。
只写与这一刻有关的人。没有可确认的主体或只想记一句话，subject 填 null，text 写完整句子。身份有疑问时可以用外观称呼。标签或单一发色都不足以认人。
台词里提到或喊到的人可以按原意写名字（转述用常用名，逐字引文保留原文），不代表这个人出镜或说了这句话。
说话人还有明确的问答衔接、说话人标识等依据时直接写名字。如果只认出了画面人物，就用名字写可见动作或镜头，对白另行转述，不把台词硬分给某人。
一次发言对应一个 beat，问与答、被打断与接话必须换 beat，根据称呼对象、回应和对应画面重新判断 subject，一条 beat 内不能换说话人。无法确认谁接话可另写 {"subject":null,"text":"接着有人……"}。
转述另一人的说法要写清层次，尤其要分清谁在抱怨、被抱怨的人给了什么理由。写完检查每个名字后面的动词是否确实属于她。
"""


class CharacterLibrary:
    def __init__(self, store, media_root):
        self.store = store
        self.media_root = media_root
        self.profile_lock = asyncio.Lock()
        with store.connect() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS viewing_contexts (
                id TEXT PRIMARY KEY, film TEXT, edition TEXT, mode TEXT, series TEXT, ordinal INTEGER, payload TEXT);
            CREATE TABLE IF NOT EXISTS character_windows (
                view TEXT, start INTEGER, end REAL, record TEXT, PRIMARY KEY(view,start));
            CREATE TABLE IF NOT EXISTS watched_windows (view TEXT, start INTEGER, PRIMARY KEY(view,start));
            CREATE TABLE IF NOT EXISTS watched_editions (film TEXT, mode TEXT, view TEXT, PRIMARY KEY(film,mode));
            CREATE TABLE IF NOT EXISTS character_sightings (
                view TEXT, start INTEGER, person TEXT, appearance TEXT, facts TEXT, frame_at REAL, jpeg BLOB,
                PRIMARY KEY(view,start,person));
            CREATE INDEX IF NOT EXISTS character_series ON viewing_contexts(series,mode,ordinal);
            CREATE TABLE IF NOT EXISTS character_profiles (id TEXT PRIMARY KEY, payload TEXT, art BLOB);
            CREATE TABLE IF NOT EXISTS character_search (lookup TEXT PRIMARY KEY, profile TEXT, retry_after REAL);
            """)

    def register(self, req):
        tags = []
        title = req.title
        if req.bili_key:
            path = self.media_root / req.bili_key / "source.json"
            if path.exists():
                info = json.loads(path.read_text())
                title, tags = info["title"], info.get("tags", [])
        series, season, episode = episode_info(title)
        if req.series and req.episode:
            series, season, episode = req.series, req.season, req.episode
        auto, reason = ("story", "已关联正片剧集") if req.series and req.episode else classify(title, tags)
        mode = auto if req.mode == "auto" else req.mode
        # A fan edit cannot join the episodic continuity through its tags.
        ordinal = season * 10000 + episode if episode and mode == "story" else 0
        scope = character_profiles.norm(series) if ordinal else req.video_id
        labels = tags if mode == "fan" else []
        ident = key("cast-v3", req.video_id, req.source_version, mode, scope, ordinal, labels)
        payload = dict(id=ident, mode=mode, series=series, season=season, episode=episode, tags=labels, title=title)
        with self.store.connect() as db:
            db.execute("INSERT OR IGNORE INTO viewing_contexts VALUES (?,?,?,?,?,?,?)",
                       (ident, req.video_id, req.source_version, mode, scope, ordinal, json.dumps(payload)))
        return dict(payload, automatic=auto, reason=reason)

    def view(self, ident, film=None, edition=None):
        with self.store.connect() as db:
            row = db.execute("SELECT * FROM viewing_contexts WHERE id=?", (ident,)).fetchone()
        if not row or (film is not None and (film, edition) != (row["film"], row["edition"])):
            raise ProviderError("影片或陪看模式已改变，请重新打开视频。", 409)
        return dict(row)

    async def profiles(self, view):
        if view["mode"] != "fan":
            return []
        ctx = json.loads(view["payload"])
        entries = character_profiles.candidates(ctx["tags"], ctx["title"])
        async with self.profile_lock:
            now = time.time()
            with self.store.connect() as db:
                cached = {r["lookup"]: r["profile"] for lookup, _, _ in entries for r in db.execute(
                    "SELECT * FROM character_search WHERE lookup=? AND retry_after>?", (lookup, now))}
            missing = [e for e in entries if e[0] not in cached]
            results = await asyncio.gather(*(character_profiles.fetch_profile(*e, [ctx["title"], *ctx["tags"]]) for e in missing))
            with self.store.connect() as db:
                for (lookup, _, _), (profile, art, success) in zip(missing, results):
                    pid = profile["id"] if profile else None
                    if profile:
                        db.execute("INSERT OR REPLACE INTO character_profiles VALUES (?,?,?)", (pid, json.dumps(profile), art))
                    cached[lookup] = pid
                    db.execute("INSERT OR REPLACE INTO character_search VALUES (?,?,?)",
                               (lookup, pid, now + (30*86400 if profile else 86400 if success else 60)))
                return [(json.loads(r["payload"]), r["art"]) for pid in dict.fromkeys(cached.get(e[0]) for e in entries)
                        if pid for r in db.execute("SELECT * FROM character_profiles WHERE id=?", (pid,))]

    def watched(self, interval):
        view = self.view(interval.view_id)
        with self.store.connect() as db:
            db.execute("INSERT OR IGNORE INTO watched_windows VALUES (?,?)", (interval.view_id, interval.start))
            db.execute("INSERT OR REPLACE INTO watched_editions VALUES (?,?,?)", (view["film"], view["mode"], view["id"]))

    def visible(self, view, cutoff, query="", limit=12, profiles=()):
        # A paid lookahead request can finish after switching videos. Only actual playback
        # marks a window as watched. The playback cutoff also applies on rewind.
        works = {character_profiles.norm(p["work"]) for p, _ in profiles}
        cross_fan = ",".join("?" for _ in works) or "NULL"
        with self.store.connect() as db:
            rows = db.execute(f"""SELECT s.view,s.start,s.person,s.appearance,s.facts,s.frame_at,
                w.end,v.ordinal,v.payload,v.series,s.jpeg IS NOT NULL AS has_ref FROM character_sightings s
                JOIN character_windows w USING(view,start) JOIN watched_windows USING(view,start)
                JOIN viewing_contexts v ON v.id=s.view WHERE (v.id=? AND w.end<=?) OR (
                EXISTS (SELECT 1 FROM watched_editions a WHERE a.film=v.film AND a.mode=v.mode AND a.view=v.id)
                AND ((?='story' AND v.mode='story' AND v.series=? AND v.ordinal>0 AND v.ordinal<?) OR
                (?='fan' AND v.mode='story' AND v.series IN ({cross_fan}))))
                ORDER BY v.ordinal,w.end""", (view["id"], cutoff, view["mode"], view["series"], view["ordinal"],
                                               view["mode"], *works)).fetchall()
        people = {}
        for r in rows:
            p = people.setdefault(r["person"], dict(id=r["person"], facts=[], appearance="", references=[]))
            p["appearance"] = r["appearance"]
            ctx = json.loads(r["payload"])
            origin = dict(title=ctx["title"], start=r["start"], end=r["end"], view=r["view"])
            for fact in json.loads(r["facts"]):
                if not any(f["kind"] == fact["kind"] and f["value"] == fact["value"] for f in p["facts"]):
                    p["facts"].append(dict(fact, **origin))
            if r["has_ref"]:
                p["references"].append((r["view"], r["start"], r["appearance"]))
            p["last"] = origin
            p["series"] = r["series"]
            # Reinserting keeps the most recently seen people at the end.
            people[r["person"]] = people.pop(r["person"])
        persons = list(people.values())
        if works:
            allowed_names = {character_profiles.norm(a) for profile, _ in profiles for a in profile["aliases"]}
            persons = [p for p in persons if p["last"]["view"] == view["id"] or any(
                f["kind"] == "称呼" and character_profiles.norm(f["value"]) in allowed_names for f in p["facts"])]
        ranking = lexical_order([p["appearance"] + " ".join(f["value"] for f in p["facts"]) for p in persons], query)
        return [persons[i] for i in ranking[:limit]]

    def references(self, people, limit=3):
        frames = []
        with self.store.connect() as db:
            for p in people:
                if not p["references"] or len(frames) >= limit:
                    continue
                view, start, appearance = p["references"][-1]
                row = db.execute("SELECT jpeg FROM character_sightings WHERE view=? AND start=? AND person=?",
                                 (view, start, p["id"])).fetchone()
                frames.append(("历史人物参考 " + p["id"] + " · " + appearance, row["jpeg"]))
        return frames

    def previous_matches(self, view_id, start):
        with self.store.connect() as db:
            rows = db.execute("""SELECT s.person AS id,s.appearance
                FROM character_sightings s JOIN character_profiles p ON p.id=s.person
                WHERE s.view=? AND s.start=?""", (view_id, start))
            return [dict(r) for r in rows]

    def snapshot(self, view_id, cutoff):
        with self.store.connect() as db:
            rows = db.execute("""SELECT start,end,record,(mode != 'fan' OR
                COALESCE(json_extract(record,'$.fan_name_version'),0) >= ?) AS current
                FROM character_windows JOIN viewing_contexts ON viewing_contexts.id=view
                WHERE view=? ORDER BY start""", (FAN_NOTE_VERSION, view_id)).fetchall()
        return dict(records=[json.loads(r["record"]) for r in rows if r["end"] <= cutoff],
                    cached_starts=[r["start"] for r in rows if r["current"]], window_seconds=15)

    def save(self, view, window, record, sightings, frames, known):
        cues = {"字幕": window.captions, "原声": window.audio.cues if window.audio else []}
        with self.store.connect() as db:
            if not db.execute("INSERT OR IGNORE INTO character_windows VALUES (?,?,?,?)",
                    (view["id"], window.start, window.end, json.dumps(record, ensure_ascii=False))).rowcount:
                # Refresh legacy prose in place. Later windows can refer to the original
                # sightings and frames. Their IDs and the supporting media must stay stable.
                if view["mode"] == "fan":
                    changes = {k:record[k] for k in ("note", "quip", "usage_id", "fan_name_version") if k in record}
                    db.execute("""UPDATE character_windows SET record=json_patch(record,?)
                        WHERE view=? AND start=? AND COALESCE(json_extract(record,'$.fan_name_version'),0) < ?""",
                        (json.dumps(changes, ensure_ascii=False), view["id"], window.start, FAN_NOTE_VERSION))
                return
            for i, person in sightings:
                pid = person.person if person.person in known else "p-" + key(view["id"], window.start, i)[:16]
                facts = []
                for f in person.facts:
                    matches = [c for c in cues.get(f.source, []) if f.evidence in c.text]
                    if f.source in cues and not matches:
                        continue
                    if f.kind == "称呼" and (f.source == "画面" or f.value not in f.evidence):
                        continue
                    fact = f.model_dump()
                    if matches:
                        fact.update(evidence_start=matches[-1].start, evidence_end=matches[-1].end)
                    facts.append(fact)
                at, jpeg = None, None
                last_ref = db.execute("SELECT MAX(start) FROM character_sightings WHERE view=? AND person=? AND start<? AND jpeg IS NOT NULL",
                                      (view["id"], pid, window.start)).fetchone()[0]
                if person.frame and person.frame <= len(frames) and (last_ref is None or window.start-last_ref >= 120
                        or any(f["kind"] == "称呼" for f in facts)):
                    at, jpeg = frames[person.frame - 1]
                db.execute("INSERT OR IGNORE INTO character_sightings VALUES (?,?,?,?,?,?,?)",
                    (view["id"], window.start, pid, person.appearance, json.dumps(facts, ensure_ascii=False), at, jpeg))
