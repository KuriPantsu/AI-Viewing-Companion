import pytest
from fastapi.testclient import TestClient

from backend.app import app

client = TestClient(app)


def ask(cutoff, question="是谁拿走了钥匙？", **overrides):
    return client.post("/api/answer", json={
        "request_id": "test-request", "video_id": "demo-keys", "source_version": "1",
        "cutoff_seconds": cutoff, "timeline_revision": 0, "question": question, "method": "mock",
        **overrides,
    })


def test_reveal_and_rewind_do_not_reuse_future_answer():
    early = ask(5).json()
    assert early["answerability"] == "unknown"
    assert early["evidence"] == []
    clue = ask(20).json()
    assert clue["answerability"] == "uncertain"
    assert "甲" in clue["answer"] and "乙" not in clue["answer"]
    reveal = ask(45).json()
    assert reveal["answerability"] == "answerable"
    assert "乙" in reveal["answer"]
    rewind = ask(20, timeline_revision=1).json()
    assert rewind["answer"] == clue["answer"]
    assert rewind["timeline_revision"] == 1
    assert "key-taker-2" not in rewind["memory_record_ids"]


@pytest.mark.parametrize("cutoff", [0, 3.999, 4, 11.999, 12, 39.999, 40, 60])
def test_every_exposed_record_and_evidence_respects_cutoff(cutoff):
    response = client.get("/api/memory", params={"video_id": "demo-keys", "source_version": "1", "cutoff_seconds": cutoff})
    assert response.status_code == 200
    for item in response.json()["records"]:
        assert item["available_at"] <= cutoff
        assert all(evidence["end_seconds"] <= cutoff for evidence in item["evidence"])
        assert (item["revision"] < 2 or item["event_id"] == "key-location") if cutoff < 40 else True
    answer = ask(cutoff, "目前发生了什么？").json()
    assert all(evidence["end_seconds"] <= cutoff for evidence in answer["evidence"])
    if cutoff < 40:
        assert "乙" not in answer["answer"]


def test_new_revision_supersedes_old_in_snapshot():
    rows = client.get("/api/memory", params={"video_id": "demo-keys", "source_version": "1", "cutoff_seconds": 45}).json()["records"]
    assert {row["record_id"] for row in rows} == {"key-location-3", "key-taker-2"}


@pytest.mark.parametrize("overrides", [{"video_id": "local-123"}, {"source_version": "another-file"}])
def test_unprocessed_source_never_receives_demo_facts(overrides):
    response = ask(45, **overrides).json()
    assert response["answerability"] == "unprocessed"
    assert not response["evidence"] and not response["memory_record_ids"]
    assert "乙" not in response["answer"]


@pytest.mark.parametrize("overrides", [
    {"cutoff_seconds": -1}, {"cutoff_seconds": 61}, {"question": "   "},
    {"question": "x" * 1001}, {"timeline_revision": -1}, {"method": "A"}, {"future_context": "乙"},
])
def test_invalid_requests_are_rejected(overrides):
    assert ask(5, **overrides).status_code == 422


def test_unknown_question_does_not_fabricate_answer():
    answer = ask(45, "明天天气如何？").json()
    assert answer["answerability"] == "unsupported"
    assert answer["evidence"] == []


def test_demo_metadata_does_not_ship_future_records():
    metadata = client.get("/api/demo").json()
    assert "records" not in metadata
    assert "乙" not in str(metadata)


def test_demo_supports_range_requests_for_seeking():
    response = client.get("/media/demo.mp4", headers={"Range": "bytes=0-31"})
    assert response.status_code == 206
    assert len(response.content) == 32
    assert response.headers["content-range"].startswith("bytes 0-31/")


def test_unknown_hosts_are_rejected():
    assert client.get("/api/health", headers={"host": "untrusted.example"}).status_code == 400
