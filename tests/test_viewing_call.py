import json

import httpx
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.playback_notes import PlaybackNotes


def test_voice_uses_completed_notes_up_to_asr_even_when_request_started_earlier(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture")
    route_contexts, evidence_contexts = [], []

    def model(request):
        context = json.loads(json.loads(request.content)["messages"][-1]["content"])
        if "history" in context:
            route_contexts.append(context)
            if "睡意" in context["question"]:
                result = {"action": "chat", "answer": "困了呀？", "emotion": "idle"}
            else:
                result = {"action": "lookup", "question": "刚才是谁拿了钥匙？"}
        else:
            evidence_contexts.append(context)
            result = {"answer": context["moments"][-1]["note"], "source_ids": [context["moments"][-1]["id"]],
                      "answerability": "answerable", "emotion": "happy"}
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(result)}}]})

    api = TestClient(create_app(tmp_path / "db", httpx.MockTransport(model)))
    folder = PlaybackNotes(tmp_path / "playback-notes", None).folder("film", "v1")
    folder.mkdir(parents=True)
    for start, text in [(15, "钥匙还在。"), (30, "乙拿走了钥匙。"), (45, "后来的一幕。")]:
        row = dict(id=f"n-{start}", start=start, end=start+15, note=text, captions=[])
        (folder / f"{start:06}.json").write_text(json.dumps(row))
    playback = dict(video_id="film", source_version="v1", request_id="test", timeline_revision=3,
                    speech_start_seconds=39.9, cutoff_seconds=45.9, question="刚才是谁？", method="V")
    body = dict(playback=playback, history=[{"user": "那把钥匙呢？"}])
    for cutoff, ids in [(45.9, ["n-15","n-30"]), (45, ["n-15","n-30"]), (44.999, ["n-15"])]:
        playback["cutoff_seconds"] = cutoff
        resp = api.post("/api/call/viewing-reply", json=body)
        assert resp.status_code == 200, resp.text
        assert resp.json()["memory_record_ids"] == ids
        evidence = evidence_contexts[-1]
        assert evidence["speech_start_seconds"] == 39.9 and evidence["cutoff_seconds"] == cutoff
        assert evidence["question"] == "刚才是谁拿了钥匙？"
        assert [r["id"] for r in evidence["moments"]] == ids
        assert route_contexts[-1]["history"] == body["history"]
    body["notes_ready"] = False
    assert "没准备好" in api.post("/api/call/viewing-reply", json=body).json()["answer"]
    playback["question"] = "我有点睡意。"
    assert api.post("/api/call/viewing-reply", json=body).json() == {"answer": "困了呀？", "emotion":"idle"}
    assert len(evidence_contexts) == 3
    playback["cutoff_seconds"] = 35
    assert api.post("/api/call/viewing-reply", json=body).status_code == 422
