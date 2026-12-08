import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.events import EventMemory

# A different film from the demo exercises the normal import API.
CLIPS = [
    ("s1", 0, 5, "书在窗边。"),
    ("s2", 5, 12, "林走过窗边，书消失了，没人看见谁拿的。"),
    ("s3", 12, 20, "空镜，没有新线索。"),
    ("s4", 20, 30, "苏拿出书，说是自己带走的。"),
]
TOPIC = "书的去向"


class BookProvider:
    def __init__(self):
        self.calls = []
        self.invalid_ref = False
        self.invalid_citation = False

    def handle(self, request):
        context = json.loads(json.loads(request.content)["messages"][-1]["content"])
        self.calls.append(context)
        if "clip" in context:
            clip_id = context["clip"]["clip_id"]
            refs = context["prior_events"]
            claims = {"s1": ("书在窗边。", "fact"), "s2": ("书消失，可能与林有关。", "hypothesis"),
                      "s4": ("苏自述带走了书。", "fact")}
            changes = []
            if clip_id in claims:
                claim, status = claims[clip_id]
                changes.append(dict(ref=refs[0]["ref"] if refs else None, topic=TOPIC,
                                    status=status, claim=claim, entities=["书"], event_time=None))
            if self.invalid_ref and clip_id == "s2":
                changes.append(dict(ref=99, topic="坏引用", claim="错误", status="fact", entities=[], event_time=None))
            value = {"changes": changes}
        elif "passages" in context:
            clue = next(p for p in context["passages"] if p["source_id"] == "s2")
            value = dict(answer=clue["excerpt"], answerability="uncertain", emotion="idle", source_ids=["s2"])
        else:
            event = context["events"][0]
            value = dict(answer=event["claim"], answerability="uncertain" if event["status"] == "hypothesis" else "answerable",
                         emotion="idle", source_ids=["not-supplied" if self.invalid_citation else event["source_id"]])
        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(value)}}],
                                         "usage": {"prompt_tokens": 150, "completion_tokens": 25}})


@pytest.fixture
def book(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-only")
    monkeypatch.setenv("DEEPSEEK_MODEL", "deepseek-flash")
    monkeypatch.setenv("VIEWING_DAILY_API_CALLS", "100")
    fake = BookProvider()
    path = tmp_path / "film.sqlite3"
    transport = httpx.MockTransport(fake.handle)
    app = create_app(path, transport)
    packet = dict(video_id="book", source_version="v1", title="窗边", duration_seconds=30,
                  clips=[dict(clip_id=i, start_seconds=a, end_seconds=b, transcript=t) for i, a, b, t in CLIPS])
    with TestClient(app) as client:
        assert client.post("/api/clips/import", json=packet).status_code == 200
        yield client, fake, path, transport, app, packet


def at(cutoff):
    return dict(video_id="book", source_version="v1", cutoff_seconds=cutoff)


def ask(client, cutoff, **extra):
    request = dict(**at(cutoff), request_id="test", timeline_revision=0, question="谁拿走了书？", method="C")
    return client.post("/api/answer", json={**request, **extra})


def test_revisions_and_raw_evidence_survive_restart_and_rewind(book):
    client, fake, path, transport, _, _ = book
    early = ask(client, 20).json()
    assert early["answerability"] == "uncertain" and "苏" not in early["answer"]
    assert early["evidence"][0]["text"] == CLIPS[1][3]
    assert len(fake.calls) == 5 and "苏" not in json.dumps(fake.calls, ensure_ascii=False)
    late = ask(client, 30).json()
    assert late["evidence"][0]["text"] == CLIPS[-1][3]
    record = client.get("/api/events", params=at(30)).json()["records"][0]
    assert record["revision"] == 3 and record["supersedes_id"] == early["memory_record_ids"][0]
    assert late["memory_record_ids"] == [record["record_id"]]
    with TestClient(create_app(path, transport)) as restarted:
        rewind = ask(restarted, 20, timeline_revision=2).json()
        assert rewind["answer"] == early["answer"] and rewind["memory_record_ids"] == early["memory_record_ids"]
        assert len(rewind["usage_ids"]) == 2 and "苏" not in json.dumps(fake.calls[-2:], ensure_ascii=False)
        history = restarted.get("/api/events", params={**at(20), "event_id": record["event_id"]}).json()
        assert [r["revision"] for r in history["records"]] == [1, 2]
        assert history["processed_until"] == 20 and history["next_update_at"] == 30
        assert restarted.get("/api/summaries", params=at(30)).json()["records"] == []
    log = client.get("/api/usage").json()["recent"]
    assert {r["operation"] for r in log} == {"event_extract", "event_answer", "event_reread"}
    assert all(r["model"] == "deepseek-flash" and r["details"]["prompt_tokens"] == 150 for r in log)


def test_invalid_change_rolls_back_both_revisions_and_checkpoint(book):
    client, fake, *_ = book
    fake.invalid_ref = True
    assert ask(client, 20).status_code == 502
    snapshot = client.get("/api/events", params=at(20)).json()
    assert snapshot["processed_until"] == 5 and snapshot["records"][0]["revision"] == 1
    fake.invalid_ref = False
    retried = ask(client, 20).json()
    assert retried["processed_until"] == 20 and len(retried["usage_ids"]) == 4
    fake.invalid_citation = True
    assert ask(client, 20).status_code == 502


def test_persona_on_first_answer_and_reread_after_rewind(book):
    client, fake, *_ = book
    card = dict(name="肥宅鱼", appearance="蓝白鲸鱼娘", personality="看细节", style="慢悠悠")
    early = ask(client, 20, persona=card).json()
    assert all("persona" not in call for call in fake.calls if "clip" in call)
    assert "events" in fake.calls[-2] and "passages" in fake.calls[-1]
    assert fake.calls[-2]["persona"] == fake.calls[-1]["persona"] == card
    late = ask(client, 30, persona=card).json()
    assert late["answerability"] == "answerable" and late["evidence"][0]["evidence_id"] == "s4"
    count = len(fake.calls)
    changed = {**card, "style": "语气平静"}
    rewind = ask(client, 20, persona=changed, timeline_revision=1).json()
    assert len(fake.calls) == count + 2
    for call in fake.calls[count:]:
        assert call["persona"] == changed and call["cutoff_seconds"] == 20
        assert "苏" not in json.dumps(call, ensure_ascii=False)
    assert rewind["evidence"] == early["evidence"] and rewind["answerability"] == early["answerability"] == "uncertain"
    assert rewind["memory_record_ids"] == early["memory_record_ids"]


def test_no_fallback_to_other_video_version_model_or_future(book, monkeypatch):
    client, fake, _, _, _, packet = book
    assert ask(client, 4.99).json()["answerability"] == "unknown"
    assert ask(client, 30, video_id="absent").json()["answerability"] == "unprocessed"
    assert not fake.calls
    assert ask(client, 30).status_code == 200
    for args in [{"source_version": "other"}, {"video_id": "other"}]:
        assert client.get("/api/events", params={**at(30), **args}).json()["records"] == []
    assert client.post("/api/clips/import", json={**packet, "source_version": "v2"}).status_code == 200
    assert client.get("/api/events", params={**at(30), "source_version": "v2"}).json()["processed_until"] == 0
    monkeypatch.setenv("DEEPSEEK_MODEL", "deepseek-v4-pro")
    assert client.get("/api/events", params=at(30)).json()["records"] == []
    assert ask(client, 20).json()["model"] == "deepseek-v4-pro"
    assert "苏" not in json.dumps(fake.calls[-1], ensure_ascii=False)


def test_parallel_prepare_processes_each_clip_once(book):
    client, fake, _, _, app, _ = book
    async def run():
        service = EventMemory(app.state.store, app.state.provider)
        return await asyncio.gather(service.prepare("book", "v1", 30), service.prepare("book", "v1", 20))
    results = asyncio.run(run())
    assert sum(r["created"] for r in results) == 4
    assert len(fake.calls) == 4
    assert client.get("/api/events", params=at(30)).json()["records"][0]["revision"] == 3
