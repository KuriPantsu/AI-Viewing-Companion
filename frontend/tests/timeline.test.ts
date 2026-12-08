import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptsAnswer } from '../src/timeline.ts';
import type { AnswerRequest, AnswerResponse } from '../src/api.ts';

const request: AnswerRequest = { request_id: 'request-1', video_id: 'film-1', source_version: 'v1', cutoff_seconds: 45, timeline_revision: 0, question: '谁拿走了钥匙？', method: 'mock' };
const response: AnswerResponse = { ...request, answer: '乙', answerability: 'answerable', evidence: [], emotion: 'happy', memory_record_ids: [], latency_ms: 5 };
const view = { video_id: 'film-1', source_version: 'v1', timeline_revision: 0, current_time: 45 };

test('normal playback can advance while a matching answer is pending', () => {
  assert.equal(acceptsAnswer(request, response, { ...view, current_time: 47 }, false), true);
});
test('a late future answer is discarded after rewind', () => {
  assert.equal(acceptsAnswer(request, response, { ...view, current_time: 20, timeline_revision: 1 }, false), false);
});
test('seeking away and back to the same time still invalidates the old branch', () => {
  assert.equal(acceptsAnswer(request, response, { ...view, timeline_revision: 2 }, false), false);
});
test('switching video or source version cannot display a previous answer', () => {
  assert.equal(acceptsAnswer(request, response, { ...view, video_id: 'film-2' }, false), false);
  assert.equal(acceptsAnswer(request, response, { ...view, source_version: 'v2' }, false), false);
});
test('aborted and mismatched replies are rejected even if the playback time matches', () => {
  assert.equal(acceptsAnswer(request, response, view, true), false);
  for (const change of [{ request_id: 'request-2' }, { video_id: 'film-2' }, { source_version: 'v2' }, { cutoff_seconds: 60 }]) {
    assert.equal(acceptsAnswer(request, { ...response, ...change }, view, false), false);
  }
});
test('a backward time change without a seek event is also rejected', () => {
  assert.equal(acceptsAnswer(request, response, { ...view, current_time: 10 }, false), false);
});

test('a reveal cannot cross even a millisecond of the playback boundary', () => {
  const atReveal = { ...request, cutoff_seconds: 40 };
  const reply = { ...response, cutoff_seconds: 40 };
  assert.equal(acceptsAnswer(atReveal, reply, { ...view, current_time: 39.999 }, false), false);
  assert.equal(acceptsAnswer(atReveal, reply, { ...view, current_time: 40 }, false), true);
});

test('a baseline answer cannot be displayed as an event-memory answer', () => {
  assert.equal(acceptsAnswer({ ...request, method: 'C' }, { ...response, method: 'B' }, view, false), false);
});
