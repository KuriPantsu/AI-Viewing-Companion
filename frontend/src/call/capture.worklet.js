// The browser's microphone echo canceller is the first line of defence. Match residual
// speaker audio against the actual film + TTS mix, including the tail after playback stops.
function energy(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return sum;
}

class SpeakerReference {
  constructor(frameLength) {
    this.step = Math.max(1, Math.round(sampleRate / 3000));
    this.maxDelay = Math.ceil(sampleRate * .4);
    this.start = this.maxDelay + this.step;
    this.raw = new Float32Array(this.start + frameLength);
    this.low = new Float32Array(this.raw.length);
    this.micLow = new Float32Array(Math.floor(frameLength / this.step));
    this.tail = 0;
  }

  append(frame) {
    if (energy(frame) > frame.length * 1e-8) this.tail = this.maxDelay + frame.length;
    else if (this.tail <= 0) return;
    else this.tail -= frame.length;
    this.raw.copyWithin(0, frame.length);
    this.low.copyWithin(0, frame.length);
    this.raw.set(frame, this.start);
    // A low-pass copy lets us search the entire acoustic delay range at ~3 kHz.
    let sum = 0;
    for (let i = this.start - this.step; i < this.start; i++) sum += this.raw[i];
    for (let i = this.start; i < this.raw.length; i++) {
      sum += this.raw[i] - this.raw[i - this.step];
      this.low[i] = sum / this.step;
    }
  }

  subtractPath(mic, micEnergy) {
    const step = this.step;
    let coarseEnergy = 0;
    for (let j = 0; j < this.micLow.length; j++) {
      let sum = 0;
      for (let i = j * step; i < (j + 1) * step; i++) sum += mic[i];
      const sample = this.micLow[j] = sum / step;
      coarseEnergy += sample * sample;
    }
    let best = coarseEnergy * .16;
    let lag = -1;
    for (let d = 0; d <= this.maxDelay; d += step) {
      let cross = 0, power = 0;
      let index = this.start + step - 1 - d;
      for (let j = 0; j < this.micLow.length; j++, index += step) {
        const ref = this.low[index];
        cross += this.micLow[j] * ref;
        power += ref * ref;
      }
      const explained = cross * cross / (power + 1e-9);
      if (explained > best) { best = explained; lag = d; }
    }
    if (lag < 0) return micEnergy;

    // Refine to a sample and fit signed gain so speaker volume changes do not set off VAD.
    best = 0;
    let offset = 0, gain = 0;
    for (let d = Math.max(0, lag - step); d <= Math.min(this.maxDelay, lag + step); d++) {
      let cross = 0, power = 0;
      const start = this.start - d;
      for (let i = 0; i < mic.length; i += 3) {
        const ref = this.raw[start + i];
        cross += mic[i] * ref;
        power += ref * ref;
      }
      const fit = cross / (power + 1e-9);
      if (cross * fit > best) { best = cross * fit; gain = fit; offset = start; }
    }
    if (best * 3 < micEnergy * .16 || Math.abs(gain) > 8) return micEnergy;
    for (let i = 0; i < mic.length; i++) mic[i] -= gain * this.raw[offset + i];
    return energy(mic);
  }

  clean(mic) {
    const original = energy(mic);
    let remaining = original;
    if (this.tail > 0 && original > mic.length * .000025) {
      remaining = this.subtractPath(mic, original);
      // A second delayed path handles a prominent reflection. Keep independent near-end speech.
      if (remaining < original && remaining > original * .10)
        remaining = this.subtractPath(mic, remaining);
      if (remaining < original * .10) { mic.fill(0); remaining = 0; }
    }
    return Math.sqrt(remaining / mic.length);
  }
}

// Gate and segment on the audio thread so a backgrounded tab does not lose syllables.
// This node has a silent output. Raw microphone audio never goes to the speakers.
class CallCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.epoch = 0;
    this.armed = false;
    this.frame = new Float32Array(Math.round(sampleRate * .02));
    this.farFrame = new Float32Array(this.frame.length);
    this.sideFrame = new Float32Array(this.frame.length);
    this.speaker = new SpeakerReference(this.frame.length);
    this.stereoSide = new SpeakerReference(this.frame.length);
    this.primeSamples = options?.processorOptions?.primeReference ? this.speaker.maxDelay : 0;
    this.offset = 0;
    this.reset();
    this.port.onmessage = ({data}) => {
      if (data.closed) { this.closed = true; return; }
      this.epoch = data.epoch;
      this.armed = data.armed;
      this.reset();
    };
  }
  reset() {
    this.frame.fill(0);
    this.frames = [];
    this.active = false;
    this.loud = 0;
    this.quiet = 0;
    this.noise = .002;
  }
  accept(frame) {
    let rms = this.speaker.clean(frame);
    if (rms > .005 && this.stereoSide.tail > 0) rms = this.stereoSide.clean(frame);
    const playback = this.speaker.tail > 0 || this.stereoSide.tail > 0;
    const onset = playback ? .018 : .012;
    const threshold = Math.max(this.active ? .006 : onset, this.noise * (this.active ? 2 : 3.2));
    this.frames.push(frame);
    if (!this.active) {
      if (this.frames.length > 17) this.frames.shift();
      if (rms < threshold) this.noise += .035 * (rms - this.noise);
      this.loud = rms > threshold ? this.loud + 1 : 0;
      if (this.loud < (playback ? 6 : 4)) return;
      this.active = true;
      this.port.postMessage({type: 'start', epoch: this.epoch});
    }
    this.quiet = rms > threshold ? 0 : this.quiet + 1;
    if (this.quiet < 36 && this.frames.length < 4500) return;
    // Retain a short tail. Downsample the complete utterance to an upload-sized mono buffer.
    const count = this.frames.length - Math.max(0, this.quiet - 6);
    const length = count * frame.length;
    const rate = Math.min(16000, sampleRate);
    const pcm = new Int16Array(Math.floor(length * rate / sampleRate));
    let read = 0;
    for (let i = 0; i < pcm.length; i++) {
      const end = Math.min(length, Math.floor((i + 1) * sampleRate / rate));
      let sum = 0;
      const n = end - read;
      while (read < end) {
        sum += this.frames[Math.floor(read / frame.length)][read % frame.length];
        read++;
      }
      pcm[i] = Math.round(Math.max(-1, Math.min(1, sum / n)) * 32767);
    }
    this.port.postMessage({type: 'utterance', epoch: this.epoch, pcm, rate}, [pcm.buffer]);
    this.armed = false;
    this.reset();
  }
  process(inputs, outputs) {
    if (this.closed) return false;
    const input = inputs[0]?.[0];
    const reference = inputs[1]?.[0];
    const right = inputs[1]?.[1];
    const length = outputs[0][0].length;
    let start = 0;
    while (start < length) {
      const count = Math.min(this.frame.length - this.offset, length - start);
      if (this.armed && input) this.frame.set(input.subarray(start, start + count), this.offset);
      else this.frame.fill(0, this.offset, this.offset + count);
      if (right) {
        // Keep both the centre mix (dialogue and TTS) and stereo differences that
        // reach the microphone at unequal levels from the two physical speakers.
        for (let i = 0; i < count; i++) {
          const l = reference[start + i], r = right[start + i];
          this.farFrame[this.offset + i] = (l + r) * .5;
          this.sideFrame[this.offset + i] = (l - r) * .5;
        }
      } else {
        if (reference) this.farFrame.set(reference.subarray(start, start + count), this.offset);
        else this.farFrame.fill(0, this.offset, this.offset + count);
        this.sideFrame.fill(0, this.offset, this.offset + count);
      }
      this.offset += count;
      start += count;
      if (this.offset === this.frame.length) {
        this.offset = 0;
        this.speaker.append(this.farFrame);
        this.stereoSide.append(this.sideFrame);
        if (this.primeSamples > 0) {
          this.primeSamples -= this.frame.length;
          if (this.primeSamples <= 0) this.port.postMessage({type:'primed'});
        }
        if (this.armed) {
          const completed = this.frame;
          this.frame = new Float32Array(completed.length);
          this.accept(completed);
        }
      }
    }
    return true;
  }
}
registerProcessor('call-capture', CallCapture);
