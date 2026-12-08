import asyncio
import hashlib
import json
from unittest.mock import AsyncMock

from backend.vision_trial import VisionTrial


def test_replay_and_rewind_of_background_notes(tmp_path):
    image = b"frame from the first shot"
    (tmp_path / "frame.jpg").write_bytes(image)
    segments = [
        {"id": "first", "start": 0, "end": 2,
         "frames": [{"at": 0.5, "file": "frame.jpg", "sha256": hashlib.sha256(image).hexdigest()}],
         "captions": [{"start": 1, "end": 2, "text": "谁呀？"}]},
        {"id": "second", "start": 2, "end": 3, "frames": [], "captions": []},
    ]
    (tmp_path / "input.json").write_text(json.dumps({"version": "v1", "segments": segments}))
    provider = AsyncMock()
    provider.json_completion.side_effect = [
        ({"note": "有人问了一句。", "visual": "窗户", "voices": [
            {"id": 1, "speaker": None, "reason": "画外音"}]}, "usage-1"),
        ({"note": "一片云。", "visual": "云", "voices": []}, "usage-2"),
    ]
    trial = VisionTrial(tmp_path, provider)
    reopened = VisionTrial(tmp_path, provider)

    async def play():
        trial.start()
        reopened.start()
        assert trial.snapshot(2)["waiting"]
        await trial.task
        reopened.start()
        assert reopened.task is None

    asyncio.run(play())
    assert provider.json_completion.await_count == 2
    first_call = provider.json_completion.await_args_list[0]
    assert first_call.kwargs["frames"] == [(0.5, image)]
    assert first_call.args[2]["captions"] == [{"id": 1, **segments[0]["captions"][0]}]
    assert len(reopened.snapshot(3)["records"]) == 2
    visible = reopened.snapshot(2)["records"]
    assert [note["id"] for note in visible] == ["first"]
    assert visible[0]["voices"][0]["speaker"] is None
    assert reopened.snapshot(1.999)["records"] == []
