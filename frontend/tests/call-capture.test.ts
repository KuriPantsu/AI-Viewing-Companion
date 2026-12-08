import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../src/call/capture.worklet.js', import.meta.url), 'utf8');
type Event = {type: string; pcm?: Int16Array};

function simulate(rate: number, speaker: Float32Array, userStarts?: number, oppositeStereo = false) {
  const events: (Event & {time: number})[] = [];
  let time = 0;
  class Processor {
    port = {postMessage: (e: Event) => events.push({...e, time})};
  }
  const capture = runInNewContext(source + '\nnew CallCapture()', {
    AudioWorkletProcessor: Processor, registerProcessor() {}, sampleRate:rate, Math, Float32Array, Int16Array,
  });
  capture.port.onmessage({data:{armed:true, epoch:1}});
  const delay = Math.round(rate * .0927), reflection = Math.round(rate * .1163);
  const dry = new Float32Array(128), reference = new Float32Array(128);
  let filtered = 0;
  for (let pos=0; pos<speaker.length + rate*1.2; pos+=128) {
    for (let i=0; i<128; i++) {
      const at = pos+i, t = at/rate;
      const echo = .62*(speaker[at-delay] || 0) - .24*(speaker[at-reflection] || 0);
      filtered += .34*(echo-filtered);
      const userTime = userStarts === undefined ? -1 : t-userStarts;
      // A distinctive first syllable, then a different pitch for the rest of the sentence.
      const near = userTime < 0 || userTime > .48 ? 0 :
        .16*Math.sin(2*Math.PI*(userTime < .07 ? 710 : 380)*userTime);
      dry[i] = filtered + near;
      reference[i] = speaker[at] || 0;
    }
    time = (pos+128)/rate;
    const channels = oppositeStereo ? [reference, reference.map(sample => -sample)] : [reference];
    capture.process([[dry],channels], [[new Float32Array(128)]]);
  }
  return events;
}

for (const rate of [44100,48000]) {
  test('speaker leakage and its tail stay silent, overlapping first syllable survives at '+rate, () => {
    const sound = Float32Array.from({length:rate*2.2}, (_,i) => {
      const t = i/rate, pitch = 1070*t + 6*Math.sin(11*t);
      return (.23+.12*Math.sin(17*t))*(Math.sin(pitch)+.55*Math.sin(pitch*3)+.25*Math.sin(1512*t));
    });
    assert.deepEqual(simulate(rate,sound),[]);
    assert.deepEqual(simulate(rate,sound,undefined,true),[],'stereo ambience cancelling in the mono mix');
    const events = simulate(rate,sound,.8);
    assert.deepEqual(events.map(e=>e.type),['start','utterance']);
    assert.ok(events[0].time >= .8 && events[0].time < 1, 'detect the independent input within 200 ms');
    const pcm = events[1].pcm!;
    // Only the first 70 ms of the injected utterance contains 710 Hz.
    let firstSyllable = 0;
    for (let start=0; start+480<pcm.length; start+=160) {
      let x=0, y=0;
      for (let i=0; i<480; i++) {
        const phase = 2*Math.PI*710*i/16000;
        x += pcm[start+i]*Math.cos(phase); y += pcm[start+i]*Math.sin(phase);
      }
      firstSyllable = Math.max(firstSyllable,Math.hypot(x,y)/480/32768);
    }
    assert.ok(firstSyllable>.045,'the uploaded recording contains the first syllable');
  });
}
