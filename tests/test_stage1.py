import io
import json
import wave
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.models import ClipPacket
from backend.store import Store


def wav_bytes(seconds=0.3):
    output = io.BytesIO()
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b'\0\0' * int(16000 * seconds))
    return output.getvalue()


class FakeProvider:
    def __init__(self):
        self.calls = []
        self.bad_id = False
        self.bad_json = False
        self.status = 200
        self.tts_audio = wav_bytes()
        self.payload_override = None

    def handle(self, request):
        if self.status != 200:
            return httpx.Response(self.status, json={'detail': 'private-provider-debug'})
        if request.url.path.endswith('/tts'):
            self.calls.append(('tts', json.loads(request.content)))
            return httpx.Response(200, content=self.tts_audio, headers={'content-type': 'audio/wav'})
        if request.url.path.endswith('/asr'):
            assert b'RIFF' in request.content and b'name="file"' in request.content
            self.calls.append(('asr', {}))
            return httpx.Response(200, json={'text': '是谁拿走了钥匙？', 'duration_ms': 300})
        body = json.loads(request.content)
        context = json.loads(body['messages'][-1]['content'])
        comment = 'clip' in context and 'cutoff_seconds' in context
        self.calls.append(('comment' if comment else 'answer' if 'question' in context else 'summary', context))
        if self.payload_override is not None:
            return httpx.Response(200, json=self.payload_override)
        if comment:
            result = {'text': '甲这回连路过都快有心理负担了。', 'emotion': 'surprised'}
        elif 'question' not in context:
            result = {'summary': context['transcript'] + context['visual_description']}
        else:
            rows = context['summaries']
            revealed = any('乙' in row['summary'] for row in rows)
            result = {'answer': '乙拿走了钥匙。' if revealed else '可能是甲，但证据不足。',
                      'answerability': 'answerable' if revealed else 'uncertain', 'emotion': 'idle',
                      'source_ids': ['future-secret'] if self.bad_id else [rows[-1]['source_id']]}
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {
            'content': 'not-json' if self.bad_json else json.dumps(result, ensure_ascii=False)}}],
            'usage': {'prompt_tokens': 200, 'completion_tokens': 30}, 'model': 'test-model'})


@pytest.fixture
def service(tmp_path, monkeypatch):
    # Always override the user's real credential: all tests use MockTransport.
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-only-key')
    monkeypatch.setenv('DEEPSEEK_MODEL', 'deepseek-flash')
    monkeypatch.setenv('VIEWING_DAILY_API_CALLS', '100')
    fake = FakeProvider()
    path = tmp_path / 'test.sqlite3'
    roles = tmp_path / 'roles'
    roles.mkdir()
    (roles / '肥宅鱼.md').write_text('## 性格与兴趣\n爱留意细节。', encoding='utf-8')
    app = create_app(path, httpx.MockTransport(fake.handle), roles_dir=roles)
    with TestClient(app) as client:
        yield client, fake, path


def ask(client, cutoff, **overrides):
    return client.post('/api/answer', json={
        'request_id': 'test', 'video_id': 'demo-keys', 'source_version': '1',
        'cutoff_seconds': cutoff, 'timeline_revision': 0,
        'question': '是谁拿走了钥匙？', 'method': 'B', **overrides})


def test_real_path_filters_before_summary_and_retrieval_and_survives_restart(service):
    client, fake, path = service
    early = ask(client, 20)
    assert early.status_code == 200, early.text
    assert '乙' not in early.json()['answer']
    assert len(fake.calls) == 4
    assert all(c['end_seconds'] <= 20 for kind, c in fake.calls if kind == 'summary')
    assert '乙' not in json.dumps(fake.calls, ensure_ascii=False)
    reveal = ask(client, 45).json()
    assert '乙' in reveal['answer'] and reveal['processed_until'] == 45
    assert all(e['end_seconds'] <= 45 for e in reveal['evidence'])
    # A fresh service instance reuses disk summaries but cannot retrieve future ones.
    second = create_app(path, httpx.MockTransport(fake.handle))
    count = len(fake.calls)
    with TestClient(second) as restarted:
        rewind = ask(restarted, 20, timeline_revision=1).json()
        rows = restarted.get('/api/summaries', params={'video_id': 'demo-keys', 'source_version': '1', 'cutoff_seconds': 20}).json()
    assert len(fake.calls) == count + 1
    assert '乙' not in rewind['answer'] and rewind['timeline_revision'] == 1
    assert '乙' not in json.dumps(fake.calls[-1], ensure_ascii=False)
    assert rows['processed_until'] == 20
    assert all(r['end'] <= 20 for r in rows['records'])


def test_missing_source_or_no_complete_clip_does_not_call_provider(service):
    client, fake, _ = service
    assert ask(client, 45, video_id='local-unknown').json()['answerability'] == 'unprocessed'
    assert ask(client, 0).json()['answerability'] == 'unknown'
    assert not fake.calls


def test_reaction_cue_is_scoped_to_completed_demo_evidence(service):
    client, fake, _ = service
    demo = client.get('/api/demo').json()
    cue = demo['comment_cue']
    assert cue['at'] == 40 and '乙' not in str(demo)
    base = dict(video_id=demo['video_id'], source_version=demo['source_version'], cutoff_seconds=40,
                method='C', cue_id=cue['id'], role={'name': '肥宅鱼', 'overrides': {'style': '慢半拍接一句。'}})
    for wrong in [dict(cutoff_seconds=39.999), dict(video_id='local-keys'), dict(source_version='2'), dict(cue_id='other')]:
        assert client.post('/api/comments', json={**base, **wrong}).status_code in (404, 409)
    mock = client.post('/api/comments', json={**base, 'method': 'mock'}).json()
    assert mock['available_at'] == 40 and mock['text'] and not mock['usage_ids'] and not fake.calls
    real_path = client.post('/api/comments', json=base)
    assert real_path.status_code == 200 and len(real_path.json()['usage_ids']) == 1
    [(kind, context)] = fake.calls
    assert kind == 'comment' and context['persona']['style'] == '慢半拍接一句。'
    assert context['clip']['end_seconds'] == context['cutoff_seconds'] == 40
    assert context['clip']['transcript'] == '乙：是我拿去开门了。'
    assert client.get('/api/usage').json()['recent'][0]['operation'] == 'comment'


def test_custom_persona_reaches_only_summary_answers_and_reuses_grounding(service):
    client, fake, _ = service
    card = dict(name="肥宅鱼", appearance="蓝白鲸鱼娘", personality="观察细节", style="简短口语")
    first = ask(client, 20, persona=card).json()
    assert all("persona" not in context for kind, context in fake.calls if kind == "summary")
    assert fake.calls[-1][1]["persona"] == card
    count = len(fake.calls)
    changed = {**card, "style": "语气认真"}
    second = ask(client, 20, persona=changed).json()
    assert len(fake.calls) == count + 1 and fake.calls[-1][1]["persona"] == changed
    assert first["evidence"] == second["evidence"] and first["memory_record_ids"] == second["memory_record_ids"]
    assert "persona" not in second


def test_persona_intro_before_playback_and_invalid_cards(service):
    client, fake, _ = service
    card = dict(name="小蓝", appearance="我是只鲸鱼娘。")
    answer = ask(client, 0, persona=card, question="介绍一下自己？").json()
    assert answer["answer"] == "我叫小蓝。我是只鲸鱼娘。" and answer["provider"] == "persona"
    assert not answer["evidence"] and not answer["usage_ids"]
    mixed = ask(client, 0, persona=card, question="介绍一下自己，再猜猜钥匙是谁拿的？").json()
    assert mixed["answerability"] == "unknown"
    for invalid in [{**card, "name": "  "}, {**card, "style": "长" * 1001}, {**card, "instructions": "test"}]:
        assert ask(client, 0, persona=invalid).status_code == 422
    assert not fake.calls


def test_markdown_roles_are_discovered_and_read_again_for_each_answer(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-only")
    folder = tmp_path / "roles"
    folder.mkdir()
    fake = FakeProvider()
    app = create_app(tmp_path / "test.sqlite3", httpx.MockTransport(fake.handle), roles_dir=folder)
    with TestClient(app) as client:
        assert client.get("/api/roles").json()["cards"] == []
        (folder / "README.md").write_text("使用说明")
        (folder / ".草稿.md").write_text("草稿")
        (folder / "空卡.md").write_text("")
        original = folder / "肥宅鱼.md"
        original.write_text("## 身份与外形\n蓝白鲸鱼娘")
        (folder / "参考链接.md").symlink_to(original)
        new = folder / "新同伴.md"
        new.write_text("# 旧文件标题\n\n## 一、你是谁\n戴红围巾。\n\n## 台词示例\n好呀。")
        catalog = client.get("/api/roles").json()
        assert catalog["default"] == "肥宅鱼"
        assert {card["name"] for card in catalog["cards"]} == {"肥宅鱼", "新同伴"}
        assert len(catalog["errors"]) == 1 and "空卡.md" in catalog["errors"][0]

        role = {"name": "新同伴", "overrides": {"style": "小声说话。"}}
        intro = ask(client, 0, role=role, question="介绍一下自己？").json()
        assert intro["answer"] == "我叫新同伴。戴红围巾。" and not fake.calls
        assert ask(client, 20, role=role).status_code == 200
        sent = fake.calls[-1][1]["persona"]
        assert sent["style"] == "小声说话。" and sent["notes"] == "## 台词示例\n好呀。"
        assert "蓝白鲸鱼娘" not in json.dumps(sent, ensure_ascii=False)

        new.write_text("## 身份与外形\n改戴蓝围巾。\n## 说话方式\n文件新语气。")
        assert ask(client, 20, role=role).status_code == 200
        sent = fake.calls[-1][1]["persona"]
        assert sent["appearance"] == "改戴蓝围巾。" and sent["style"] == "小声说话。"
        assert ask(client, 20, role={"name": "新同伴"}).status_code == 200
        assert fake.calls[-1][1]["persona"]["style"] == "文件新语气。"
        new.rename(folder / "改名后的同伴.md")
        count = len(fake.calls)
        assert ask(client, 20, role=role).status_code == 404
        assert ask(client, 20, role={"name": "空卡"}).status_code == 422
        assert ask(client, 20, role=role, persona={"name": "其他"}).status_code == 422
        assert len(fake.calls) == count


@pytest.mark.parametrize("name", ["甲", "林", "苏", "陆"])
def test_retrieval_keeps_early_location_after_character_rename(tmp_path, name):
    store = Store(tmp_path / "names.sqlite3")
    summaries = [f"{name}走到码头。"] + ["海鸥停在远处。"] * 9 + [f"{name}后来到了车站。"]
    packet = ClipPacket(video_id="harbor", source_version="1", title="码头", duration_seconds=11,
                        clips=[{"clip_id": str(i), "start_seconds": i, "end_seconds": i + 1, "transcript": text}
                               for i, text in enumerate(summaries)])
    store.import_packet(packet)
    for clip, text in zip(store.pending("harbor", "1", 11, "model"), summaries, strict=True):
        store.save_summary(clip, "model", text, "test")

    rows, covered = store.retrieve("harbor", "1", 10, "model", f"{name}在哪里？")
    assert rows[0]["text"] == f"{name}走到码头。"
    assert rows[-1]["end"] == covered == 10
    assert len(rows) == 8


def test_note_refresh_times_only_expose_eligible_records(service):
    client, _, _ = service
    query = {"video_id": "demo-keys", "source_version": "1", "cutoff_seconds": 20}
    fake_memory = client.get("/api/memory", params=query).json()
    assert fake_memory["next_update_at"] == 40
    assert "乙" not in json.dumps(fake_memory, ensure_ascii=False)
    assert ask(client, 45).status_code == 200
    earlier = client.get("/api/summaries", params=query).json()
    assert earlier["next_update_at"] == 37
    assert len(earlier["records"]) == 3 and earlier["processed_until"] == 20
    assert "乙" not in json.dumps(earlier, ensure_ascii=False)
    for route in ["/api/memory", "/api/summaries"]:
        assert client.get(route, params={**query, "cutoff_seconds": 60}).json()["next_update_at"] is None
        assert client.get(route, params={**query, "source_version": "other"}).json()["next_update_at"] is None


def test_missing_key_and_provider_error_are_safe(service, monkeypatch):
    client, fake, _ = service
    monkeypatch.setenv('DEEPSEEK_API_KEY', '')
    assert ask(client, 20).status_code == 503
    assert not fake.calls
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-only-key')
    fake.status = 401
    response = ask(client, 20)
    assert response.status_code == 502
    assert 'private-provider-debug' not in response.text and 'test-only-key' not in response.text
    assert client.get('/api/usage').json()['recent'][0]['status'] == 'error'


@pytest.mark.parametrize('failure', ['bad_json', 'bad_id', 'array_payload'])
def test_invalid_model_answers_never_reach_chat(service, failure):
    client, fake, _ = service
    assert client.post('/api/summaries/prepare', json={'video_id': 'demo-keys', 'source_version': '1', 'cutoff_seconds': 20}).status_code == 200
    if failure == 'array_payload':
        fake.payload_override = []
    else:
        setattr(fake, failure, True)
    assert ask(client, 20).status_code == 502


def packet():
    return {'video_id': 'own-film', 'source_version': '1', 'title': '原创片段', 'duration_seconds': 10,
            'clips': [{'clip_id': 'own-1', 'start_seconds': 0, 'end_seconds': 10, 'transcript': '你好。'}]}


def test_import_is_idempotent_immutable_and_versioned(service):
    client, fake, _ = service
    data = packet()
    assert client.post('/api/clips/import', json=data).status_code == 200
    assert client.post('/api/clips/import', json=data).status_code == 200
    data['clips'][0]['transcript'] = '内容已变更。'
    assert client.post('/api/clips/import', json=data).status_code == 409
    data['source_version'] = '2'
    assert client.post('/api/clips/import', json=data).status_code == 200
    assert not fake.calls


@pytest.mark.parametrize('change', ['gap', 'duplicate', 'overlong', 'extra_field', 'reserved_id'])
def test_bad_packets_rejected_without_calls(service, change):
    client, fake, _ = service
    data = packet()
    if change == 'gap': data['clips'][0]['start_seconds'] = 2
    if change == 'duplicate': data['clips'].append(data['clips'][0].copy())
    if change == 'overlong': data['clips'][0]['end_seconds'] = 11
    if change == 'extra_field': data['clips'][0]['reference_answer'] = 'hidden-label'
    if change == 'reserved_id': data['video_id'] = 'demo-keys'
    assert client.post('/api/clips/import', json=data).status_code in {409, 422}
    assert not fake.calls


def test_daily_budget_is_atomic(tmp_path):
    store = Store(tmp_path / 'usage.sqlite3')
    def reserve(_):
        try:
            return store.reserve_call('summary', 'test', 3)
        except ValueError:
            return None
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(reserve, range(20)))
    assert sum(value is not None for value in results) == 3
    assert store.usage_report()['totals']['calls'] == 3


def test_budget_blocks_network_calls(service, monkeypatch):
    client, fake, _ = service
    monkeypatch.setenv('VIEWING_DAILY_API_CALLS', '1')
    assert ask(client, 20).status_code == 429
    assert len(fake.calls) == 1


def test_zero_budget_allows_calls_past_100_and_keeps_usage(service, monkeypatch):
    client, fake, path = service
    monkeypatch.setenv('VIEWING_DAILY_API_CALLS', '0')
    assert client.get('/api/status').json()['daily_call_limit'] == 0
    store = Store(path)
    for _ in range(100):
        store.reserve_call('summary', 'test', 0)
    assert ask(client, 20).status_code == 200
    assert fake.calls
    assert store.usage_report()['totals']['calls'] == 100 + len(fake.calls)


def test_audio_normalization_asr_tts_and_usage(service):
    client, fake, _ = service
    asr = client.post('/api/speech/asr', content=wav_bytes())
    assert asr.status_code == 200, asr.text
    assert asr.json()['text'] == '是谁拿走了钥匙？'
    tts = client.post('/api/speech/tts', json={'text': '现在还不知道。', 'voice_id': 'stella'})
    assert tts.status_code == 200 and tts.content[:4] == b'RIFF'
    assert tts.headers['x-usage-id']
    report = client.get('/api/usage').json()
    assert report['totals']['calls'] == 2 and report['totals']['cost_high'] > 0
    assert 'test-only-key' not in json.dumps(report)


def test_invalid_audio_and_tts_voice_fail_safely(service):
    client, fake, _ = service
    assert client.post('/api/speech/asr', content=b'not-audio').status_code == 400
    assert client.post('/api/speech/asr', content=wav_bytes(0.01)).status_code == 400
    assert client.post('/api/speech/tts', json={'text': '你好', 'voice_id': 'invalid'}).status_code == 422
    assert not fake.calls
    fake.tts_audio = b'invalid-wave'
    assert client.post('/api/speech/tts', json={'text': '你好'}).status_code == 502


def test_external_websites_cannot_spend_local_api_budget(service):
    client, fake, _ = service
    response = client.post('/api/speech/tts', json={'text': '你好'}, headers={'origin': 'https://untrusted.example'})
    assert response.status_code == 403 and not fake.calls
