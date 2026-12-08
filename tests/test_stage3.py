import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.events import packed


@pytest.fixture
def film(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "local-test")
    calls = []
    options = {"invalid_citation": False, "extract": True}
    secret = "钥匙背面刻着海棠。"

    def respond(request):
        ctx = json.loads(json.loads(request.content)["messages"][-1]["content"])
        calls.append(ctx)
        if "clip" in ctx:
            changes = []
            if options["extract"]:
                changes = [dict(ref=None, topic="刻字", claim="有人检查钥匙，但刻字待核实。",
                                status="unknown", entities=["钥匙"], event_time=None)]
            data = dict(changes=changes)
        elif "events" in ctx:
            data = dict(answer="还看不清刻字。", answerability="uncertain", emotion="doubtful",
                        source_ids=[ctx["events"][0]["source_id"]])
        else:
            hit = next((p for p in ctx["passages"] if secret in p["excerpt"]), None)
            data = dict(answer=secret if hit else "现在仍未看清。", answerability="answerable" if hit else "unknown",
                        emotion="idle", source_ids=["future"] if options["invalid_citation"] else ([hit["source_id"]] if hit else []))
        return httpx.Response(200, json={"choices":[{"finish_reason":"stop", "message":{"content":json.dumps(data)}}],
                                         "usage":{"prompt_tokens":200, "completion_tokens":20}})

    app = create_app(tmp_path / "stage3.sqlite3", httpx.MockTransport(respond))
    long_text = "灯光打在桌面。" * 1000 + secret
    packet = dict(video_id="engraving", source_version="1", title="刻字", duration_seconds=45, clips=[
        dict(clip_id="table", start_seconds=0, end_seconds=37, transcript="钥匙背面有刻字，但画面模糊。"),
        dict(clip_id="engraving", start_seconds=37, end_seconds=40, transcript=long_text),
        dict(clip_id="future", start_seconds=40, end_seconds=45, transcript="下一幕的私密暗号是橙子。"),
    ])
    with TestClient(app) as client:
        assert client.post("/api/clips/import", json=packet).is_success
        def ask(t):
            return client.post("/api/answer", json=dict(video_id="engraving", source_version="1",
                cutoff_seconds=t, request_id="q", timeline_revision=0, method="C", question="钥匙背面刻着什么？"))
        yield client, calls, options, ask, secret


def test_targeted_reread_at_reveal_and_rewind(film):
    client, calls, _, ask, secret = film
    early = ask(39.9).json()
    assert early["reread_chars"] == 0 and early["answerability"] == "uncertain"
    assert early["processed_until"] == 37
    assert secret not in packed(calls)
    revealed = ask(40).json()
    first, reread = calls[-2:]
    assert secret not in packed(first["events"]) and secret in packed(reread["passages"])
    assert "橙子" not in packed(calls)
    assert revealed["answer"] == secret and revealed["answerability"] == "answerable"
    assert [e["evidence_id"] for e in revealed["evidence"]] == ["engraving"]
    assert revealed["reread_chars"] == len(packed(reread["passages"]))
    assert revealed["retrieved_chars"] == len(packed(first["events"])) + revealed["reread_chars"] <= 6000
    log = next(row for row in client.get("/api/usage").json()["recent"] if row["operation"] == "event_reread")
    assert log["id"] in revealed["usage_ids"] and log["cost_high"] > 0
    assert log["details"]["cutoff_seconds"] == 40 and log["details"]["retrieved_chars"] == revealed["reread_chars"]
    calls.clear()
    rewind = ask(39.9).json()
    assert rewind["answer"] == early["answer"] and rewind["evidence"] == early["evidence"]
    assert secret not in packed(calls) and rewind["reread_chars"] == 0


def test_reread_cannot_cite_a_future_clip_even_when_in_db(film):
    _, _, options, ask, _ = film
    options["invalid_citation"] = True
    assert ask(40).status_code == 502


def test_raw_lookup_when_extraction_found_no_events(film):
    _, calls, options, ask, secret = film
    options["extract"] = False
    unknown = ask(39.9).json()
    assert unknown["answerability"] == "unknown" and not unknown["evidence"]
    assert secret not in packed(calls)
    result = ask(40).json()
    assert result["answer"] == secret and result["memory_record_ids"] == []
    assert result["retrieved_chars"] == result["reread_chars"] > 0


def test_conflicting_witnesses_remain_together_in_reread():
    from backend.events import reread_context
    from backend.models import Evidence

    sources = [
        Evidence(evidence_id="a", start_seconds=0, end_seconds=8, text="林说钥匙交给了苏。"),
        Evidence(evidence_id="b", start_seconds=8, end_seconds=16, text="苏说自己没有见过钥匙。"),
        Evidence(evidence_id="c", start_seconds=16, end_seconds=20, text="桌上的钥匙有一道划痕。"),
    ]
    entries = [dict(source_id=s.evidence_id, start=s.start_seconds, end=s.end_seconds, excerpt=s.text)
               for s in sources[:2]]
    def reread(budget):
        return reread_context(sources, entries, {"a","b"}, "钥匙是谁拿的？", budget)
    result = reread(3000)
    assert [entry["source_id"] for entry in result] == ["a","b","c"]
    assert reread(len(packed(result))) == result
    assert reread(len(packed(result))-1) == []


@pytest.mark.parametrize(("method", "endpoint"), [("B", "summaries"), ("C", "events")])
def test_fast_forward_blocks_answer_until_preparation_catches_up(tmp_path, monkeypatch, method, endpoint):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "local-test")
    def respond(request):
        ctx = json.loads(json.loads(request.content)["messages"][-1]["content"])
        assert "question" not in ctx
        data = {"changes":[]} if "prior_events" in ctx else {"summary":"库房无人。"}
        return httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":json.dumps(data)}}]})
    app = create_app(tmp_path / "batch.sqlite3", httpx.MockTransport(respond))
    packet = dict(video_id="warehouse", source_version="1", title="库房", duration_seconds=60, clips=[
        dict(clip_id=str(i), start_seconds=i, end_seconds=i+1, transcript="库房无人。") for i in range(15)])
    with TestClient(app) as client:
        assert client.post("/api/clips/import", json=packet).is_success
        at = dict(video_id="warehouse", source_version="1", cutoff_seconds=15.5)
        blocked = client.post("/api/answer", json=dict(**at, request_id="fast", timeline_revision=1,
                                                      method=method, question="谁在场？"))
        assert blocked.status_code == 409 and "3" in blocked.json()["detail"]
        def snapshot(t):
            return client.get("/api/"+endpoint, params={**at,"cutoff_seconds":t}).json()
        assert snapshot(15.5)["remaining"] == 3 and snapshot(15.5)["processed_until"] == 12
        assert snapshot(4)["remaining"] == 0 and snapshot(4)["processed_until"] == 4
        resumed = client.post("/api/"+endpoint+"/prepare", json=at).json()
        assert resumed["created"] == 3 and resumed["remaining"] == 0
        assert snapshot(15.5)["processed_until"] == 15
