import { requestJSON, responseError, type RoleSelection } from '../api';
import { mouthLevel } from '../lip-sync';
import type { setupMicrophone } from '../microphone';

type State = 'idle' | 'connecting' | 'listening' | 'recording' | 'transcribing' | 'thinking' | 'synthesizing' | 'speaking';
export type Turn = {user: string; assistant?: string};
export type SpokenReply = {answer: string; emotion: string};
type ReplyProvider<R extends SpokenReply> = (text: string, history: Turn[], signal: AbortSignal) => Promise<R>;

export function ordinaryReply(role: RoleSelection): ReplyProvider<SpokenReply> {
  return (text, history, signal) => requestJSON('/api/call/reply', {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({text, history, role}), signal});
}

type CallEvents<R extends SpokenReply> = {
  state: (state: State) => void;
  message: (who: 'user' | 'assistant', text: string, reply?: R) => void;
  notice: (text: string) => void;
  emotion: (value: string) => void;
  interrupted: () => void;
};

function wav(pcm: Int16Array, rate: number): Blob {
  const header = new DataView(new ArrayBuffer(44));
  function label(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i));
  }
  label(0, 'RIFF'); header.setUint32(4, 36 + pcm.byteLength, true); label(8, 'WAVE');
  label(12, 'fmt '); header.setUint32(16, 16, true); header.setUint16(20, 1, true);
  header.setUint16(22, 1, true); header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  label(36, 'data'); header.setUint32(40, pcm.byteLength, true);
  return new Blob([header.buffer, pcm.buffer as ArrayBuffer], {type:'audio/wav'});
}

// Owns a single phone call. The host supplies presentation and preferences, never a player.
export class CallSession<R extends SpokenReply = SpokenReply> {
  state: State = 'idle';
  muted = false;
  device = '';
  private session?: AbortController;
  private turn?: AbortController;
  private context?: AudioContext;
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private micSource?: MediaStreamAudioSourceNode;
  private playbackReference?: AudioNode;
  private source?: AudioBufferSourceNode;
  private outputGain?: GainNode;
  private volume = 1;
  private meter?: AnalyserNode;
  private samples = new Float32Array(1024);
  private epoch = 0;
  private armed = false;
  private autoInterrupt = true;
  private history: Turn[] = [];

  constructor(private microphone: ReturnType<typeof setupMicrophone>, private reply: ReplyProvider<R>,
    private voice: () => string, private events: CallEvents<R>,
    private pagePlayback?: () => {context: AudioContext; reference: AudioNode; audible: boolean}) {}

  private set(state: State) { this.state = state; this.events.state(state); }

  private gate(armed: boolean, reset = false) {
    if (!reset && armed === this.armed) return;
    this.armed = armed;
    this.epoch++;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = armed;
    this.capture?.port.postMessage({armed, epoch: this.epoch});
  }

  async connect(history: Turn[] = [], checkService?: (signal: AbortSignal) => Promise<void>) {
    if (this.session) return;
    const call = new AbortController();
    this.session = call;
    this.history = history.slice(-3);
    this.events.notice('');
    this.set('connecting');
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
        throw new Error('当前浏览器无法使用通话麦克风，请从本机地址用新版浏览器打开。');
      const playback = this.pagePlayback?.();
      const context = this.context = playback?.context ?? new AudioContext();
      // Resume inside the dial gesture to unlock both capture and future reply playback.
      await context.resume();
      if (call.signal.aborted) return;
      if (checkService) await checkService(call.signal);
      if (call.signal.aborted) return;
      await context.audioWorklet.addModule(new URL('./capture.worklet.js', import.meta.url));
      if (call.signal.aborted) return;
      // A film already on speakers may reach the mic before we've observed its
      // earlier samples. Prime the delay history in parallel with mic permission.
      let referenceReady: (() => void) | undefined;
      const primed = playback?.audible ? new Promise<void>(resolve => {
        referenceReady = resolve;
        call.signal.addEventListener('abort', () => resolve(), {once:true});
      }) : undefined;
      const capture = this.capture = new AudioWorkletNode(context, 'call-capture', {
        numberOfInputs:2, channelCount:2, channelCountMode:'clamped-max', outputChannelCount:[1],
        processorOptions:{primeReference:!!primed},
      });
      capture.onprocessorerror = () => this.failCall(call, '麦克风音频处理中断，请重新拨打。');
      capture.port.onmessage = ({data}) => {
        if (data.type === 'primed') { referenceReady?.(); return; }
        if (call.signal.aborted || this.muted || data.epoch !== this.epoch) return;
        if (data.type === 'start') {
          // Keep the worklet's current sentence, including the syllables that triggered interruption.
          if (this.turn) this.stopTurn();
          this.events.emotion('idle');
          this.events.notice('');
          this.set('recording');
        }
        if (data.type === 'utterance') void this.respond(wav(data.pcm, data.rate));
      };
      if (playback) {
        playback.reference.connect(capture, 0, 1);
        this.playbackReference = playback.reference;
      }
      capture.connect(context.destination);
      const stream = await this.microphone.open({channelCount:1}, () => call.signal.aborted);
      if (!stream) return;
      if (call.signal.aborted) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const track = stream.getAudioTracks()[0];
      this.device = track.label;
      track.onended = () => this.failCall(call, '麦克风已断开，请选择录音设备后重新拨打。');
      this.micSource = context.createMediaStreamSource(stream);
      this.micSource.connect(capture, 0, 0);
      if (primed) await primed;
      if (call.signal.aborted) return;
      this.listen();
    } catch (error) {
      this.failCall(call, error instanceof DOMException && error.name === 'NotAllowedError'
        ? '麦克风权限未开启，请允许本站使用麦克风，再点拨打。' : error instanceof Error ? error.message : '无法打开麦克风。');
    }
  }

  private failCall(call: AbortController, reason: string) {
    if (this.session !== call) return;
    this.hangup();
    this.events.notice(reason);
  }

  private listen(reset = false) {
    this.turn = undefined;
    this.events.emotion('idle');
    this.gate(!this.muted, reset);
    this.set('listening');
  }

  toggleMute() {
    if (!this.capture) return;
    this.muted = !this.muted;
    if (this.state === 'recording' || this.state === 'listening') this.listen();
    else {
      this.gate(this.autoInterrupt && !this.muted);
      this.events.state(this.state);
    }
  }

  setAutoInterrupt(enabled: boolean) {
    this.autoInterrupt = enabled;
    if (this.turn) this.gate(enabled && !this.muted);
  }

  setVolume(level: number) {
    this.volume = level;
    if (this.outputGain) this.outputGain.gain.value = level;
  }

  private async respond(blob: Blob) {
    // The worklet disarms itself after posting the previous utterance.
    this.gate(this.autoInterrupt && !this.muted, true);
    const turn = this.turn = new AbortController();
    const signal = turn.signal;
    try {
      this.set('transcribing');
      const {text} = await requestJSON<{text:string}>('/api/speech/asr', {method:'POST', body:blob, signal});
      if (signal.aborted) return;
      const history = this.history.slice();
      const current: Turn = {user:text};
      this.history = [...history, current].slice(-3);
      this.events.message('user', text);
      this.events.emotion('thinking');
      this.set('thinking');
      const reply = await this.reply(text, history, signal);
      if (signal.aborted) return;
      this.events.message('assistant', reply.answer, reply);
      this.events.emotion(reply.emotion);
      this.set('synthesizing');
      const response = await fetch('/api/speech/tts', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({text:reply.answer, voice_id:this.voice()}), signal});
      if (!response.ok) throw await responseError(response);
      const bytes = await response.arrayBuffer();
      if (signal.aborted) return;
      const context = this.context!;
      const audio = await context.decodeAudioData(bytes);
      if (signal.aborted) return;
      const source = this.source = context.createBufferSource();
      this.meter = context.createAnalyser();
      this.meter.fftSize = this.samples.length;
      source.buffer = audio;
      const gain = this.outputGain = context.createGain();
      gain.gain.value = this.volume;
      source.connect(this.meter).connect(gain);
      gain.connect(context.destination);
      // The echo reference must match the level actually sent to the speakers.
      gain.connect(this.capture!, 0, 1);
      source.onended = () => {
        if (signal.aborted) return;
        current.assistant = reply.answer.slice(0,1000);
        this.stopOutput();
        this.listen();
      };
      source.start();
      this.set('speaking');
    } catch (error) {
      if (signal.aborted) return;
      this.events.notice(error instanceof Error ? error.message : '本轮通话失败，可以再说一次。');
      if (this.state === 'synthesizing') this.events.interrupted();
      this.stopOutput();
      this.listen();
    }
  }

  mouthOpening() {
    if (!this.meter || this.state !== 'speaking') return 0;
    this.meter.getFloatTimeDomainData(this.samples);
    let energy = 0;
    for (const value of this.samples) energy += value * value;
    return mouthLevel(Math.sqrt(energy / this.samples.length));
  }

  private stopOutput() {
    if (this.source) {
      this.source.onended = null;
      this.source.stop();
      this.source.disconnect();
    }
    this.meter?.disconnect();
    this.outputGain?.disconnect();
    this.outputGain = undefined;
    this.source = this.meter = undefined;
  }

  private stopTurn() {
    this.turn?.abort();
    this.turn = undefined;
    if (this.state === 'speaking' || this.state === 'synthesizing') this.events.interrupted();
    this.stopOutput();
  }

  resetConversation(recent: () => Turn[]) {
    this.stopTurn();
    this.history = recent().slice(-3);
    if (this.capture && this.state !== 'connecting') this.listen(true);
  }

  interrupt() {
    if (!this.turn) return;
    this.stopTurn();
    this.listen();
  }

  hangup() {
    if (!this.session) return;
    this.session.abort();
    this.session = undefined;
    this.stopTurn();
    this.gate(false);
    this.micSource?.disconnect();
    this.micSource = undefined;
    if (this.playbackReference && this.capture) this.playbackReference.disconnect(this.capture);
    this.capture?.port.postMessage({closed:true});
    this.capture?.port.close();
    this.capture?.disconnect();
    this.capture = undefined;
    this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    this.stream = undefined;
    if (this.context && !this.pagePlayback) void this.context.close().catch(() => {});
    this.playbackReference = undefined;
    this.context = undefined;
    this.muted = false;
    this.device = '';
    this.history = [];
    this.events.emotion('idle');
    this.set('idle');
  }
}
