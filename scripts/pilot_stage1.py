"""Explicit opt-in real API pilot. Not part of pytest; each run can incur charges."""
import argparse
import io
import json
import time
import wave
from pathlib import Path

import httpx

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--run', action='store_true', help='Authorize this paid API pilot')
parser.add_argument('--base-url', default='http://127.0.0.1:8774')
args = parser.parse_args()
if not args.run:
    parser.error('Pass --run only when ready for up to 12 paid API calls with empty demo caches.')
folder = Path(__file__).resolve().parents[1] / '.artifacts/stage1'
folder.mkdir(parents=True, exist_ok=True)
report = {'started_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'steps': []}

with httpx.Client(base_url=args.base_url, timeout=600) as client:
    before = client.get('/api/usage').json()['totals']
    def post(path, label, **kwargs):
        started = time.perf_counter()
        response = client.post(path, **kwargs)
        step = {'label': label, 'status': response.status_code, 'elapsed_seconds': round(time.perf_counter()-started, 3)}
        if response.headers.get('content-type', '').startswith('application/json'):
            step['response'] = response.json()
        else:
            step['bytes'] = len(response.content)
            step['usage_id'] = response.headers.get('x-usage-id')
        report['steps'].append(step)
        print(json.dumps(step, ensure_ascii=False), flush=True)
        response.raise_for_status()
        return response
    def ask(cutoff, label, question='是谁拿走了钥匙？'):
        return post('/api/answer', label, json={
            'request_id': 'pilot-' + label, 'video_id': 'demo-keys', 'source_version': '1',
            'cutoff_seconds': cutoff, 'timeline_revision': 1 if cutoff == 20 else 0,
            'question': question, 'method': 'B'}).json()
    try:
        early = ask(20, 'early')
        late = ask(45, 'reveal')
        question = post('/api/speech/tts', 'question_tts', json={'text': '是谁拿走了钥匙？', 'voice_id': 'stella'}).content
        (folder / 'question.wav').write_bytes(question)
        start = time.perf_counter()
        recognized = post('/api/speech/asr', 'question_asr', content=question, headers={'Content-Type': 'audio/wav'}).json()['text']
        rewind = ask(20, 'rewind_voice_answer', recognized)
        answer = post('/api/speech/tts', 'answer_tts', json={'text': rewind['answer'], 'voice_id': 'stella'}).content
        (folder / 'answer.wav').write_bytes(answer)
        report['synthetic_voice_asr_to_wav_seconds'] = round(time.perf_counter()-start, 3)
        with wave.open(io.BytesIO(answer)) as audio:
            report['answer_audio_duration_seconds'] = audio.getnframes()/audio.getframerate()
        report['checks'] = {
            'early_no_reveal': '乙' not in early['answer'],
            'late_revealed': '乙' in late['answer'],
            'rewind_no_reveal': '乙' not in rewind['answer'],
            'all_evidence_within_cutoff': all(e['end_seconds'] <= r['cutoff_seconds'] for r in [early,late,rewind] for e in r['evidence']),
            'asr_matches_question': '谁' in recognized and '钥匙' in recognized,
            'rewind_reuses_summaries': len(rewind['usage_ids']) == 1,
        }
        print(json.dumps(report['checks'], ensure_ascii=False), flush=True)
    finally:
        usage = client.get('/api/usage').json()
        report['usage_before'] = before
        report['usage_after'] = usage['totals']
        report['calls_this_run'] = usage['totals']['calls']-before['calls']
        report['estimated_cost_this_run_cny'] = [usage['totals'][key]-before[key] for key in ['cost_low','cost_high']]
        (folder / 'pilot.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps({'calls': report['calls_this_run'], 'estimated_cost_cny': report['estimated_cost_this_run_cny']}), flush=True)
