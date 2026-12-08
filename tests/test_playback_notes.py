import asyncio
import base64

import pytest
from pydantic import ValidationError

from backend.models import AnswerRequest
from backend.playback_notes import PlaybackNotes, PlayingWindow

FILM = "local-" + "a" * 64
VERSION = "b" * 64


def make_window(at, **changes):
    data = dict(video_id=FILM, source_version=VERSION, position=at, duration=122,
                frames=[{"at": at + .25, "jpeg": base64.b64encode(b"\xff\xd8frame\xff\xd9").decode()}],
                captions=[])
    return PlayingWindow.model_validate({**data, **changes})


def test_runtime_boundaries():
    with pytest.raises(ValidationError):
        make_window(7, captions=[{"start": 14, "end": 16, "text": "future"}])
    with pytest.raises(ValidationError):
        make_window(7, frames=[{"at": 15, "jpeg": "abcd"}])
    assert make_window(120).end == 122


def test_concurrent_requests_seek_rewind_and_reopen(tmp_path):
    operations = []

    class Provider:
        async def json_completion(self, operation, prompt, context, **options):
            operations.append(operation)
            if operation == "answer":
                assert [r["id"] for r in context["moments"]] == ["moment-0"]
                return dict(answer="听见一句问候。", answerability="answerable", emotion="happy",
                            source_ids=["moment-0"]), "question"
            assert len(options["frames"]) == 1
            await asyncio.sleep(.02)
            return {"summary": "一小段风景。"}, "window"

    provider = Provider()
    notebook = PlaybackNotes(tmp_path, provider)
    reopened = PlaybackNotes(tmp_path, provider)

    async def play():
        first = make_window(1, captions=[{"start": 1, "end": 3, "text": "早呀"}])
        results = await asyncio.gather(notebook.prepare(first), reopened.prepare(first))
        assert sorted(r["cached"] for r in results) == [False, True]
        await notebook.prepare(make_window(120))
        assert notebook.snapshot(FILM, VERSION, 14.999)["records"] == []
        assert notebook.snapshot(FILM, VERSION, 121.9)["cached_starts"] == [0, 120]
        assert len(notebook.snapshot(FILM, VERSION, 121.9)["records"]) == 1
        assert len(notebook.snapshot(FILM, VERSION, 122)["records"]) == 2
        assert reopened.snapshot(FILM, "picture-v1", 122)["records"] == []
        assert reopened.snapshot("local-" + "c" * 64, VERSION, 122)["records"] == []
        assert (await reopened.prepare(first))["cached"]
        question = AnswerRequest(video_id=FILM, source_version=VERSION, cutoff_seconds=15,
                                 timeline_revision=1, request_id="q", method="V", question="说了什么？")
        answer = await reopened.answer(question)
        assert [e.end_seconds for e in answer.evidence] == [15]
        assert operations == ["vision_note", "vision_note", "answer"]

    asyncio.run(play())


def test_audio_evidence_finishes_before_cutoff_and_keeps_its_source(tmp_path):
    edition = "audio1-" + VERSION
    speech = {"state": "speech", "language": "ja", "cues": [{"start": 14, "end": 18, "text": "体にいい"}]}
    reference = [{"start": 16, "end": 18, "text": "对身体有害"}]
    with pytest.raises(ValidationError):
        make_window(1, audio=speech, source_version=edition)
    with pytest.raises(ValidationError):
        make_window(16, audio=speech)
    with pytest.raises(ValidationError):
        make_window(16, audio={**speech, "state": "no_audio"}, source_version=edition)

    class Provider:
        async def json_completion(self, op, prompt, context, **kwargs):
            if op == "vision_note":
                assert context["audio"] == speech and context["captions"] == reference
                return {"summary": "她给的理由是对身体好。"}, "note"
            assert context["moments"][0]["audio"] == speech
            return dict(answer="对身体好。", answerability="answerable", emotion="idle", source_ids=["moment-15"]), "q"

    async def trial():
        notes = PlaybackNotes(tmp_path, Provider())
        await notes.prepare(make_window(16, source_version=edition, audio=speech, captions=reference))
        assert notes.snapshot(FILM, edition, 29.99)["records"] == []
        assert notes.snapshot(FILM, VERSION, 30)["records"] == []
        question = AnswerRequest(video_id=FILM, source_version=edition, cutoff_seconds=30,
                                 timeline_revision=1, request_id="q", method="V", question="原声说了什么？")
        evidence = (await notes.answer(question)).evidence[0].text
        assert "原声转写 14.0–18.0s · 体にいい" in evidence and "参考字幕 · 对身体有害" in evidence
    asyncio.run(trial())


def test_conflict_context_uses_only_adjacent_completed_dialogue(tmp_path):
    from unittest.mock import AsyncMock
    from backend.dialogue import DIALOGUE_GUIDE

    provider = AsyncMock()
    provider.json_completion.return_value = ({"summary": "有人急着解释。"}, "test")
    book = PlaybackNotes(tmp_path, provider)
    edition = "audio1-" + VERSION

    def window(at, asr, sub):
        cue = {"start": at + 2, "end": at + 4}
        return make_window(at, source_version=edition, captions=[dict(cue, text=sub)],
                           audio={"state": "speech", "cues": [dict(cue, text=asr)]})

    async def play():
        first = window(0, "いいなぁ、聞いて！", "领队！听我说！")
        await book.prepare(window(30, "future", "后文"))
        await book.prepare(first)
        assert "previous_dialogue" not in provider.json_completion.await_args.args[2]
        await book.prepare(window(15, "それで？", "然后呢？"))
        _, prompt, context = provider.json_completion.await_args.args
        assert DIALOGUE_GUIDE in prompt
        assert context["previous_dialogue"] == {
            "asr": [first.audio.cues[0].model_dump()], "captions": [first.captions[0].model_dump()]}
        assert "future" not in str(context)
        assert "previous_dialogue" not in book.snapshot(FILM, edition, 30)["records"][1]
        provider.json_completion.return_value = (dict(answer="有人求助。", answerability="answerable",
                                                       emotion="idle", source_ids=["moment-0"]), "q")
        await book.answer(AnswerRequest(video_id=FILM, source_version=edition, cutoff_seconds=15.7,
                          timeline_revision=1, request_id="q", method="V", question="发生了什么？"))
        _, prompt, context = provider.json_completion.await_args.args
        assert DIALOGUE_GUIDE in prompt and len(context["moments"]) == 1
        assert context["moments"][0]["audio"]["cues"][0]["text"] == "いいなぁ、聞いて！"
        assert context["moments"][0]["captions"][0]["text"] == "领队！听我说！"

    asyncio.run(play())
