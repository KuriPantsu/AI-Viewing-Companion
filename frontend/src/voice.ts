import { requestJSON, responseError } from './api';
import { measureSpeech, mouthFramesPerSecond } from './lip-sync';
import type { setupMicrophone } from './microphone';

type VoiceState = 'idle' | 'permission' | 'recording' | 'transcribing' | 'synthesizing' | 'speaking';
type RecordingAction = 'draft' | 'send';
interface SpeechOptions { onPlaying?: () => void; commentAllowed?: () => boolean }

export class VoiceIO {
  private generation = 0;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private stopMeter?: () => void;
  private recordingAction: RecordingAction = 'draft';
  private network: AbortController | null = null;
  private audio: HTMLAudioElement | null = null;
  private volume = 1;
  private mouthLevels: Float32Array | null = null;
  private audioUrl: string | null = null;
  private commentAllowed?: () => boolean;
  private timer: ReturnType<typeof setTimeout> | null = null;
  state: VoiceState = 'idle';
  inputLabel = '';
  constructor(private onState: (state: VoiceState) => void, private onError: (text: string) => void,
    private microphone: ReturnType<typeof setupMicrophone>, private startMeter: (stream: MediaStream) => () => void) {}
  get sendingRecording(): boolean { return this.state === 'transcribing' && this.recordingAction === 'send'; }
  setVolume(level: number) {
    this.volume = level;
    if (this.audio) this.audio.volume = level;
  }
  private set(state: VoiceState): void { this.state = state; this.onState(state); }
  mouthOpening(): number {
    if (this.state !== 'speaking' || !this.audio || this.audio.paused || this.audio.ended) return 0;
    return this.mouthLevels?.[Math.floor(this.audio.currentTime * mouthFramesPerSecond)] ?? 0;
  }
  private releaseStream(): void {
    this.stopMeter?.(); this.stopMeter = undefined;
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = null;
  }
  cancel(): void {
    this.generation++;
    this.commentAllowed = undefined;
    this.network?.abort(); this.network = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.recorder = null; this.releaseStream();
    this.audio?.pause(); this.audio = null;
    this.mouthLevels = null;
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = null; this.set('idle');
  }
  async start(onText: (text: string, endedAt: number, action: RecordingAction) => void): Promise<void> {
    this.cancel();
    this.recordingAction = 'draft';
    const generation = this.generation;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { this.onError('此浏览器不支持录音，请使用文字输入。'); return; }
    this.set('permission');
    try {
      const stream = await this.microphone.open({}, () => generation !== this.generation);
      if (!stream) return;
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      this.inputLabel = stream.getAudioTracks()[0].label || '设备名称不可见';
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      this.recorder = recorder;
      const chunks: BlobPart[] = [];
      let bytes = 0;
      recorder.ondataavailable = event => {
        if (generation !== this.generation || !event.data.size) return;
        chunks.push(event.data);
        bytes += event.data.size;
        if (bytes > 8 * 1024 * 1024) { this.cancel(); this.onError('录音过大，请缩短问题。'); }
      };
      recorder.onerror = () => { if (generation === this.generation) { this.cancel(); this.onError('录音失败，请检查麦克风后重试。'); } };
      recorder.onstop = async () => {
        const endedAt = performance.now();
        if (generation !== this.generation) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null; this.releaseStream();
        this.recorder = null;
        const controller = new AbortController(); this.network = controller;
        if (this.state !== 'transcribing') this.set('transcribing');
        try {
          const data = await requestJSON<{text:string}>('/api/speech/asr', {
            method: 'POST', body: new Blob(chunks, { type: recorder.mimeType }), signal: controller.signal,
          });
          if (generation !== this.generation) return;
          const action = this.recordingAction;
          this.set('idle'); onText(data.text, endedAt, action);
        } catch (error) { if (generation === this.generation) { this.set('idle'); this.onError(error instanceof Error ? error.message : '语音识别失败。'); } }
      };
      recorder.start(250); this.set('recording');
      this.stopMeter = this.startMeter(stream);
      this.timer = setTimeout(() => this.finishRecording(), 110000);
    } catch (error) {
      if (generation !== this.generation) return;
      this.cancel();
      this.onError(error instanceof DOMException ? (error.name === 'NotAllowedError'
        ? '浏览器没有获得麦克风权限。请允许本站使用麦克风，并检查系统是否允许当前浏览器使用麦克风。'
        : '无法打开所选麦克风，请在陪看设置中检查录音设备。')
        : error instanceof Error ? error.message : '无法访问麦克风，请检查设备。');
    }
  }
  finishRecording(action: RecordingAction = 'draft'): void {
    if (this.recorder?.state !== 'recording') return;
    this.recordingAction = action;
    this.recorder.stop();
    this.set('transcribing');
  }
  cancelComment(): void {
    if (this.commentAllowed) this.cancel();
  }
  async speak(text: string, voiceId: string, {onPlaying, commentAllowed}: SpeechOptions = {}): Promise<void> {
    this.cancel(); const generation = this.generation;
    this.commentAllowed = commentAllowed;
    const controller = new AbortController(); this.network = controller; this.set('synthesizing');
    try {
      const response = await fetch('/api/speech/tts', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({text,voice_id:voiceId}), signal:controller.signal });
      if (!response.ok) throw await responseError(response);
      const blob = await response.blob();
      if (generation !== this.generation) return;
      if (commentAllowed && !commentAllowed()) { this.cancel(); return; }
      this.audioUrl = URL.createObjectURL(blob); this.audio = new Audio(this.audioUrl);
      this.audio.volume = this.volume;
      void measureSpeech(blob).then(levels => {
        if (generation === this.generation) this.mouthLevels = levels;
      }).catch(() => { /* Playback can continue if audio analysis is unavailable. */ });
      this.audio.onended = () => { if (generation === this.generation) this.cancel(); };
      this.audio.onerror = () => { if (generation === this.generation) { this.cancel(); this.onError('语音播放失败，文字回答仍可阅读。'); } };
      this.audio.onplaying = () => {
        if (generation !== this.generation) return;
        if (commentAllowed && !commentAllowed()) { this.cancel(); return; }
        this.set('speaking'); onPlaying?.();
      };
      await this.audio.play();
    } catch (error) {
      if (generation === this.generation) { this.cancel(); this.onError(error instanceof DOMException && error.name === 'NotAllowedError' ? '浏览器暂停了自动朗读，请点击消息下方的“朗读”。' : error instanceof Error ? error.message : '语音播放失败。'); }
    }
  }
}
