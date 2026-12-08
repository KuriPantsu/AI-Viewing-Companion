import asyncio
import hashlib
import json

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import bilibili
from backend.app import create_app
from backend.embedded_captions import screen_cues

BV = "BV1RVsz6PExX"


def test_page_identity_and_download_hosts():
    assert bilibili.video_page(f"https://www.bilibili.com/video/{BV}/?vd_source=token&p=2") == (BV, 2)
    assert bilibili.video_page(BV) == (BV, 1)
    for bad in [f"https://outside.example/video/{BV}", f"https://bilibili.com/video/{BV}?p=-1"]:
        with pytest.raises(HTTPException):
            bilibili.video_page(bad)
    with pytest.raises(HTTPException):
        bilibili.cdn_url("https://cdn.bilivideo.com@localhost/private")


def test_incomplete_download_retry_offline_and_range(tmp_path, monkeypatch):
    client = TestClient(create_app(tmp_path / "db.sqlite3"))
    calls, movies = [], []
    payload = b"public mp4 fixture"

    async def fetch(url, dest, limit, *, referer=None):
        calls.append(url)
        if "web-interface" in url:
            dest.write_text('{"code":0,"data":{"pages":[{"page":1,"cid":50}],"title":"test"}}')
        elif "playurl" in url:
            dest.write_text('{"code":0,"data":{"format":"mp4720","durl":[{"url":"https://cdn.bilivideo.com/video","size":18}]}}')
        elif "/x/tag/archive/tags" in url:
            dest.write_text('{"code":0,"data":[{"tag_name":"手书"},{"tag_name":"手书"}]}')
        else:
            movies.append(url)
            dest.write_bytes(payload[:3] if len(movies) == 1 else payload)

    monkeypatch.setattr(bilibili, "fetch", fetch)
    assert client.post("/api/bilibili/open", json={"url": BV}).status_code == 502
    assert not list(tmp_path.rglob("video.mp4"))
    cached = client.post("/api/bilibili/open", json={"url": BV}).json()
    assert cached["title"] == "test"
    assert client.post("/api/bilibili/open", json={"url": BV}).json() == cached
    assert len(calls) == 7
    assert cached["tags"] == ["手书"]
    response = client.get(cached["media_url"], headers={"Range": "bytes=2-5"})
    assert response.status_code == 206 and response.content == payload[2:6]


@pytest.mark.parametrize("total", [8, None])
def test_streamed_download_bytes_and_cache(tmp_path, monkeypatch, total):
    client = TestClient(create_app(tmp_path / "db.sqlite3"))
    async def metadata(endpoint, params, staging):
        if endpoint.endswith("/view"):
            return {"pages": [{"page": 1, "cid": 50}], "title": "test"}
        return {"format": "mp4", "durl": [{"url": "fixture", "size": total}]}

    async def download(url, dest, limit, *, referer):
        dest.write_bytes(b"mp4")
        await asyncio.sleep(.5)
        with dest.open("ab") as out:
            out.write(b"bytes")

    monkeypatch.setattr(bilibili, "api_data", metadata)
    monkeypatch.setattr(bilibili, "fetch", download)
    def events(value):
        response = client.post("/api/bilibili/open", headers={"Accept": "application/x-ndjson"},
                               json={"url": value})
        return [json.loads(line) for line in response.iter_lines()]

    *updates, ready = events(BV)
    assert [u["received"] for u in updates] == [0, 3, 8]
    assert all(u["total"] == total for u in updates)
    assert ready["type"] == "ready" and ready["cached"] is False
    assert events(BV) == [{**ready, "cached": True}]
    assert events("无效链接")[0]["type"] == "error"


def test_caption_band_top_multiline_and_gaps():
    def box(text, x, y, width=.5):
        return dict(text=text, x=x, y=y, width=width, height=.034)
    logo = box("角落水印", .01, .035, .2)
    scene = box("片尾标题", .24, .70)
    a, b, c = [box(t, .25, y) for t, y in [("这是第一句话", .22), ("这是第二句", .22), ("换行继续", .261)]]
    frames = [[logo, a], [logo, a], [logo], [logo, b, c], [logo, b, c], [logo, scene]]
    assert screen_cues(frames, 3) == [(0, 1, "这是第一句话"), (1.5, 2.5, "这是第二句\n换行继续")]
    assert screen_cues([[logo], []], 1) == []


def test_local_and_bili_share_captions_cache(tmp_path, monkeypatch):
    from backend import media_routes

    fake_movie = b"one movie with the same bytes"
    seen = []

    async def extract(path, cache):
        assert path.read_bytes() == fake_movie
        seen.append(path)
        return {"kind": "ocr", "vtt": "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n第一句\n"}

    monkeypatch.setattr(media_routes, "extract", extract)
    client = TestClient(create_app(tmp_path / "db.sqlite3"))
    result = client.post("/api/media/captions", content=fake_movie).json()
    key = BV + "-p1"
    folder = tmp_path / "bilibili" / key
    folder.mkdir(parents=True)
    (folder / "video.mp4").write_bytes(fake_movie)
    (folder / "source.json").write_text(json.dumps({"sha256": hashlib.sha256(fake_movie).hexdigest()}))
    assert client.post(f"/api/bilibili/{key}/captions").json() == result
    assert len(seen) == 1 and not seen[0].exists()


def test_audio_route_independent_cache_and_media_with_no_audio(tmp_path, monkeypatch):
    from backend import media_routes
    from backend.config import ROOT

    client = TestClient(create_app(tmp_path / "db.sqlite3"))
    silent = (ROOT / "data/demo/demo.mp4").read_bytes()
    result = client.post("/api/media/transcript", content=silent)
    assert result.status_code == 200 and result.json() == {"state": "no_audio", "language": None, "cues": []}
    async def fail(*args):
        pytest.fail("cached movie audio should not run again")
    monkeypatch.setattr(media_routes, "transcribe_movie", fail)
    key = BV + "-p1"
    folder = tmp_path / "bilibili" / key
    folder.mkdir(parents=True)
    (folder / "video.mp4").write_bytes(silent)
    (folder / "source.json").write_text(json.dumps({"sha256": hashlib.sha256(silent).hexdigest()}))
    assert client.post(f"/api/bilibili/{key}/transcript").json() == result.json()


def test_cloud_movie_resumes_paid_parts_and_uses_original_timeline(tmp_path, monkeypatch):
    import subprocess
    import httpx

    monkeypatch.setenv("DEEPSEEK_API_KEY", "test")
    monkeypatch.setenv("VIEWING_DAILY_API_CALLS", "0")
    movie = tmp_path / "spoken.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=640:sample_rate=16000",
                    "-t", "31.25", "-c:a", "pcm_s16le", str(movie)], check=True)
    calls = []
    def asr(request):
        assert request.url.path == "/v1/tools/asr" and b"RIFF" in request.content
        calls.append(request.content.split(b"RIFF", 1)[1][:16])
        if len(calls) == 2:
            return httpx.Response(503)
        return httpx.Response(200, json={"text": "" if len(calls) == 3 else "転写", "request_id": "sample"})

    client = TestClient(create_app(tmp_path / "db.sqlite3", httpx.MockTransport(asr)))
    url = "/api/media/transcript?engine=deepseek"
    assert client.post(url, content=movie.read_bytes()).status_code == 502
    result = client.post(url, content=movie.read_bytes()).json()
    assert result == {"engine": "deepseek", "state": "speech", "language": None, "cues": [
        {"start": 0., "end": 15., "text": "転写"}, {"start": 30., "end": 31.25, "text": "転写"}]}
    assert client.post(url, content=movie.read_bytes()).json() == result
    assert len(calls) == 4


def test_legacy_cached_video_backfills_tags_after_network_recovers(tmp_path, monkeypatch):
    folder = tmp_path / (BV + "-p1")
    folder.mkdir()
    old = {"key": folder.name, "title": "短片"}
    (folder / "source.json").write_text(json.dumps(old))
    (folder / "video.mp4").write_bytes(b"cached")
    calls = []

    async def tags(endpoint, params, staging):
        calls.append(endpoint)
        if len(calls) == 1:
            raise HTTPException(502, "offline")
        return [{"tag_name": "二创"}]

    monkeypatch.setattr(bilibili, "api_data", tags)
    assert asyncio.run(bilibili.import_video(BV, tmp_path)) == old
    assert asyncio.run(bilibili.import_video(BV, tmp_path))["tags"] == ["二创"]
    assert asyncio.run(bilibili.import_video(BV, tmp_path))["tags"] == ["二创"]
    assert calls == ["/x/tag/archive/tags"] * 2
