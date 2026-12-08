import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinMicrophone } from '../src/microphone.ts';
import { decodeSubtitles, dialogueClips, parseSubtitles, matchVideo, subtitleClips, webVtt } from '../src/subtitles.ts';

test('Mac selects the physical built-in input, even when the default routes to another device', () => {
  const devices = [
    { kind: 'audioinput', label: 'Default - MacBook Pro麦克风', deviceId: 'default' },
    { kind: 'audioinput', label: '“栗パンツ”的麦克风', deviceId: 'phone' },
    { kind: 'audioinput', label: 'MacBook Pro麦克风', deviceId: 'internal' },
  ] as const;
  assert.equal(builtinMicrophone([...devices]), 'internal');
  assert.equal(builtinMicrophone(devices.slice(0, 2)), undefined);
  assert.equal(builtinMicrophone([{kind: 'audioinput', label: '', deviceId: ''}]), undefined);
  assert.equal(builtinMicrophone([{kind: 'audioinput', label: 'Microphone (Built-in)', deviceId: 'internal'}]), 'internal');
  assert.equal(builtinMicrophone([{kind:'audioinput', label:'iPhone Built-in Microphone', deviceId:'phone'}]), undefined);
});

test('UTF-16 ASS dialogue retains punctuation and newlines, without styles or drawing paths', () => {
  const content = '[Events]\r\nFormat: Layer, Start, End, Text\r\n' +
    'Comment: 0,0:00:00.00,0:00:10.00,do not show\r\n' +
    'Dialogue: 0,0:00:01.12,0:00:04.50,{\\i1}灯里,早上好\\N{\\p1}m 1 2{\\p0}出发吧';
  const buf = new Uint8Array(Buffer.from('\ufeff' + content, 'utf16le'));
  const cues = parseSubtitles(decodeSubtitles(buf.buffer), '片段.ass');
  assert.deepEqual(cues, [{ start: 1.12, end: 4.5, text: '灯里,早上好\n出发吧' }]);
  assert.match(webVtt(matchVideo(cues, 10, 1)), /00:00:02.120 --> 00:00:05.500/);
});

test('VTT and SRT use the end of each line for question evidence, including overlapping lines', () => {
  const srt = '1\n00:00:01,000 --> 00:00:18,000\nA\n\n2\n00:00:02,000 --> 00:00:04,000\n<i>B</i>';
  const cues = parseSubtitles(srt, 'c.srt');
  const vtt = 'WEBVTT\n\nnote-id\n00:02.000 --> 00:04.000 align:start\n&lt;文字&gt;';
  assert.equal(parseSubtitles(vtt, 'c.vtt')[0].text, '<文字>');
  assert.match(webVtt(parseSubtitles(vtt, 'c.vtt')), /&lt;文字&gt;/);
  const clips = subtitleClips(cues, 20);
  assert.deepEqual(clips.map(c => [c.end_seconds, c.transcript]), [[4, 'B'], [18, 'A']]);
  assert.deepEqual(subtitleClips(matchVideo(cues, 17, 0), 17).map(c => c.transcript), ['B']);
  assert.throws(() => matchVideo(cues, 6, 0), /同一剪辑/);
});

test('automatic B/C dialogue keeps conflicting readings labeled and unlocks each after it ends', () => {
  const clips = dialogueClips([{start:7, end:10, text:'いいなぁ、聞いて！'}], '原声自动转写',
    [{start:9, end:10, text:'领队！听我说！'}, {start:14, end:21, text:'后一句'}], 30);
  assert.deepEqual(clips.map(c => c.end_seconds), [10, 21]);
  assert.match(clips[0].transcript, /原声自动转写 7.0–10.0s · いいなぁ、聞いて！/);
  assert.match(clips[0].transcript, /参考字幕 9.0–10.0s · 领队！听我说！/);
  assert.ok(!clips[0].transcript.includes('后一句'));
});
