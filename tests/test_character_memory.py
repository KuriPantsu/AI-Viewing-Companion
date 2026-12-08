import asyncio
import base64
import json
from types import SimpleNamespace

import pytest

from backend.character_profiles import bangumi
from backend.characters import ViewRequest, Watched, classify, episode_info
from backend.deepseek import ProviderError
from backend.models import AnswerRequest
from backend.playback_notes import PlaybackNotes, PlayingWindow

def jpeg(start):
    return b"\xff\xd8example" + bytes([start]) + b"\xff\xd9"


EDITION = "picture-v1"


def film(n):
    return "local-" + format(n, "064x")


def test_viewing_policy_and_stable_reference_frames(tmp_path):
    class Provider:
        result = {}
        calls = []

        async def json_completion(self, op, prompt, context, **opts):
            self.calls.append((op, context, opts))
            return self.result, "test"

    provider = Provider()
    notes = PlaybackNotes(tmp_path / "notes", provider)
    lib = notes.cast

    def register(n, title, mode="auto"):
        result = lib.register(ViewRequest(video_id=film(n), source_version=EDITION, title=title, mode=mode))
        return lib.view(result["id"])

    first = register(1, "水星领航员 第一集.mp4")
    second = register(2, "水星领航员 S01E02.mp4")
    other = register(3, "其他作品 S01E02.mp4")
    fan = register(1, "水星领航员 第一集.mp4", "fan")
    assert first["ordinal"] == 10001 and second["ordinal"] == 10002 and first["series"] == second["series"]

    async def generate(view, start, person, facts, caption):
        provider.result = dict(summary="本段小记", people=[dict(person=person, appearance="长辫粉发", frame=1, facts=facts)])
        window = PlayingWindow(view_id=view["id"], video_id=view["film"], source_version=EDITION,
            duration=60, position=start, frames=[dict(at=start+1, jpeg=base64.b64encode(jpeg(start)).decode())],
            captions=[dict(start=start+1, end=start+3, text=caption)])
        await notes.prepare(window)
        return provider.calls[-1]

    def watched(view, start):
        lib.watched(Watched(view_id=view["id"], start=start))

    async def run():
        # A separately cached fan window must never contribute to the story version.
        await generate(fan, 0, None, [dict(kind="身份", value="结局", source="字幕", evidence="未来")], "未来")
        watched(fan, 0)
        _, ctx, _ = await generate(first, 0, None, [], "你好")
        assert ctx["characters"] == [] and "profiles" not in ctx and "candidate_tags" not in ctx
        watched(first, 0)
        before = lib.visible(first, 15)
        pid = before[0]["id"]
        assert before[0]["facts"] == []
        new = dict(kind="称呼", value="灯里", source="字幕", evidence="我叫灯里")
        _, ctx, options = await generate(first, 15, pid, [new], "我叫灯里")
        assert ctx["characters"][0]["id"] == pid and options["frames"][-1][1] == jpeg(0)
        assert not lib.visible(second, 0)[0]["facts"], "preparing the reveal alone must not unlock it"
        watched(first, 15)
        assert lib.visible(first, 29.99)[0]["facts"] == []
        assert lib.visible(first, 30)[0]["facts"][0]["value"] == "灯里"
        _, ctx, options = await generate(second, 0, pid, [], "早上好")
        assert ctx["characters"] == [dict(id=pid, appearance="长辫粉发", facts=[["称呼", "灯里"]])]
        assert options["frames"][-1][1] == jpeg(15)
        assert not lib.visible(other, 0)
        provider.result = dict(answer="灯里。", answerability="answerable", emotion="idle", source_ids=[f"{pid}-0"])
        answer = await notes.answer(AnswerRequest(request_id="test",video_id=film(2), source_version=EDITION,
                    timeline_revision=1, method="V", view_id=second["id"],cutoff_seconds=0,question="她叫什么？"))
        assert answer.evidence[0].origin == "水星领航员 第一集.mp4"
        assert "结局" not in json.dumps(provider.calls[-1][1], ensure_ascii=False)
        with pytest.raises(ProviderError):
            notes.snapshot(film(2), EDITION, 50, first["id"])
        # Reopen and replay without changing the person's identity.
        again = PlaybackNotes(tmp_path / "notes", provider)
        assert again.cast.visible(first, 30)[0]["id"] == pid

    asyncio.run(run())


def test_auto_mode_and_bangumi_disambiguation():
    assert classify("灯里", ["灯里"])[0] == "story"
    assert classify("原片节选", ["动画短片", "搞笑", "灯里"])[0] == "story"
    assert classify("手书", ["灯里"])[0] == "fan"
    assert episode_info("水星领航员 第二季第十二集")[1:] == (2, 12)
    class Client:
        def reply(self, data):
            return SimpleNamespace(raise_for_status=lambda: SimpleNamespace(json=lambda: data))
        async def post(self, url, **kw):
            return self.reply({"data":[{"id":5}]})
        async def get(self, url):
            if url.endswith("/subjects"):
                return self.reply([dict(name_cn="水星领航员")])
            return self.reply(dict(name="水無灯里",infobox=[dict(key="简体中文名",value="水无灯里"),dict(key="爱好",value="散步")]))

    assert asyncio.run(bangumi(Client(), "水无灯里", ["同名的另一部作品"])) is None
    assert asyncio.run(bangumi(Client(), "水无灯里", ["水星领航员"]))["basics"] == {"爱好":"散步"}


def test_incomplete_json_recovers_once_and_replay_is_cached(tmp_path):
    from backend.deepseek import InvalidCompletion

    class Provider:
        calls = 0
        async def json_completion(self, *args, **kwargs):
            self.calls += 1
            if self.calls == 1:
                raise InvalidCompletion("malformed JSON")
            return {"summary": "空镜", "people": [], "quip": ""}, "retry"

    provider = Provider()
    notes = PlaybackNotes(tmp_path, provider)
    view = notes.cast.register(ViewRequest(video_id=film(1), source_version=EDITION, title="独立视频"))
    window = PlayingWindow(video_id=film(1), source_version=EDITION, position=0, duration=15, view_id=view["id"],
                           frames=[dict(at=1, jpeg=base64.b64encode(jpeg(0)).decode())], captions=[])
    assert asyncio.run(notes.prepare(window)) == {"cached": False}
    assert asyncio.run(notes.prepare(window)) == {"cached": True}
    assert provider.calls == 2


def test_fan_note_names_require_a_current_match_and_upgrade_cached_prose(tmp_path):
    from unittest.mock import AsyncMock
    from backend.characters import FAN_NOTE_VERSION

    provider = AsyncMock()
    notes = PlaybackNotes(tmp_path / "notes", provider)
    lib = notes.cast
    view_id = lib.register(ViewRequest(video_id=film(1), source_version=EDITION, title="二创"))["id"]
    profile = dict(id="gakumas-kotone", name="藤田言音", aliases=["藤田言音", "琴音"], work="学园偶像大师")
    other = dict(id="gakumas-saki", name="花海咲季", aliases=["咲季"], work=profile["work"])
    lib.profiles = AsyncMock(return_value=[(profile, None), (other, None)])
    window = PlayingWindow(view_id=view_id, video_id=film(1), source_version=EDITION, position=2, duration=30,
        frames=[dict(at=2, jpeg=base64.b64encode(jpeg(0)).decode())],
        captions=[dict(start=1, end=4, text="藤田言音")])
    matched = dict(person=profile["id"], appearance="双辫，黄发带", frame=1)
    provider.json_completion.return_value = (dict(people=[matched, dict(matched, person=other["id"], frame=3)],
        beats=[dict(subject=profile["id"], text="看向门口。"), dict(subject=other["id"], text="在门后。"),
               dict(subject=None, text="字幕写着「藤田言音」。")],
        quip="[[gakumas-kotone]]的发带太抢眼了。"), "first")

    async def run():
        await notes.prepare(window)
        _, _, context = provider.json_completion.await_args.args
        assert context["profiles"][0]["display_name"] == "琴音"
        assert context["profiles"][0]["name"] == "藤田言音"
        row = lib.snapshot(view_id, 15)["records"][0]
        assert row["note"] == "琴音看向门口。画面中的角色在门后。字幕写着「藤田言音」。"
        assert row["quip"].startswith("琴音")
        lib.watched(Watched(view_id=view_id, start=0))
        original_sightings = lib.visible(lib.view(view_id), 15)

        # An older notebook is still readable while the replacement is in flight.
        del row["fan_name_version"]
        row["note"] = "金发玩偶。"
        with lib.store.connect() as db:
            db.execute("UPDATE character_windows SET record=? WHERE view=? AND start=0", (json.dumps(row), view_id))
        assert lib.snapshot(view_id, 15)["cached_starts"] == []
        provider.json_completion.side_effect = ProviderError("暂时无法生成")
        with pytest.raises(ProviderError):
            await notes.prepare(window)
        assert lib.snapshot(view_id, 15)["records"][0]["note"] == "金发玩偶。"
        provider.json_completion.side_effect = None
        provider.json_completion.return_value = (dict(people=[matched], beats=[dict(subject=profile["id"], text="看向窗边。")], quip=""), "new")
        assert await notes.prepare(window) == {"cached": False}
        assert await notes.prepare(window) == {"cached": True}
        assert lib.snapshot(view_id, 14.99)["records"] == []
        updated = lib.snapshot(view_id, 15)["records"][0]
        assert updated["note"] == "琴音看向窗边。"
        assert updated["fan_name_version"] == FAN_NOTE_VERSION and updated["captions"] == row["captions"]
        assert lib.visible(lib.view(view_id), 15) == original_sightings

    asyncio.run(run())
