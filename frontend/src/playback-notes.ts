import { requestJSON } from './api';
import type { FilmBinding } from './local-library';
import type { Subtitle } from './subtitles';

export interface FilmAudio {
  engine?: 'deepseek' | 'whisper';
  state: 'speech' | 'no_speech' | 'no_audio';
  language: string | null;
  cues: Subtitle[];
}
export interface PlayingNote {
  quip?: string;
  id: string;
  start: number;
  end: number;
  note: string;
  captions: Subtitle[];
  audio?: FilmAudio;
}
interface Snapshot {
  records: PlayingNote[];
  cached_starts: number[];
  window_seconds: number;
}

function mediaEvent(video: HTMLVideoElement, name: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(name, done);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
    };
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('读取视频画面失败，可以暂停后重新播放。')); };
    const timer = window.setTimeout(fail, 12000);
    video.addEventListener(name, done);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', fail);
  });
}

// Each part of the interval gets a frame, biased towards an overlapping line of dialogue.
function sampleTimes(start: number, end: number, captions: Subtitle[]) {
  const count = Math.min(5, Math.max(1, Math.ceil((end - start) / 3)));
  const width = (end - start) / count;
  return Array.from({length: count}, (_, i) => {
    const left = start + i * width, right = left + width;
    const middle = (left + right) / 2;
    let best = middle, distance = Infinity;
    for (const cue of captions) {
      const a = Math.max(left, cue.start), b = Math.min(right, cue.end);
      if (b <= a) continue;
      const at = (a + b) / 2;
      if (Math.abs(at - middle) < distance) { best = at; distance = Math.abs(at - middle); }
    }
    return best;
  });
}

async function sampleFrames(url: string, times: number[], signal: AbortSignal) {
  const decoder = document.createElement('video');
  decoder.muted = true;
  decoder.preload = 'auto';
  const canvas = document.createElement('canvas');
  try {
    const loaded = mediaEvent(decoder, 'loadeddata', signal);
    decoder.src = url;
    await loaded;
    const scale = Math.min(1, 640 / Math.max(decoder.videoWidth, decoder.videoHeight));
    canvas.width = Math.max(1, Math.round(decoder.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(decoder.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context || !decoder.videoWidth) throw new Error('无法从这部视频读取画面。');
    const frames = [];
    for (const at of times) {
      signal.throwIfAborted();
      if (decoder.currentTime !== at) {
        const sought = mediaEvent(decoder, 'seeked', signal);
        decoder.currentTime = at;
        await sought;
      }
      context.drawImage(decoder, 0, 0, canvas.width, canvas.height);
      frames.push({at, jpeg: canvas.toDataURL('image/jpeg', 0.77).split(',')[1]});
    }
    return frames;
  } finally {
    decoder.removeAttribute('src');
    decoder.load();
  }
}

export class PlaybackNotebook {
  private watched = new Set<number>();
  private pendingWatch = new Map<number, Promise<void>>();
  private since: number;
  private cached = new Set<number>();
  private width = 0;
  private active?: AbortController;
  private failed = false;
  constructor(readonly binding: FilmBinding, private cues: Subtitle[],
    private updated: () => void, private report: (message: string) => void, private audio: FilmAudio | undefined,
    readonly viewId: string, position: number) { this.since = position; }

  seek(position: number) { this.since = position; }
  finished(start: number) { return this.watched.has(start) || this.pendingWatch.has(start); }

  confirmPlayed(video: HTMLVideoElement) {
    if (video.seeking || !video.played.length || !Number.isFinite(video.duration)) return;
    const end = Math.min(video.currentTime, video.duration);
    const first = Math.ceil((this.since - .15) / 15) * 15;
    for (let start = Math.max(0, first); start < end; start += 15) {
      const boundary = Math.min(start + 15, video.duration);
      if (end < boundary || this.watched.has(start) || this.pendingWatch.has(start)) continue;
      let complete = false;
      for (let i = 0; i < video.played.length; i++) {
        if (video.played.start(i) <= start + .15 && video.played.end(i) >= boundary - .05) complete = true;
      }
      if (!complete) continue;
      const saved = requestJSON('/api/playback/watched', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({view_id:this.viewId, start}), keepalive:true})
        .then(() => { this.watched.add(start); }).catch(() => {}).finally(() => this.pendingWatch.delete(start));
      this.pendingWatch.set(start, saved);
    }
  }

  async read(cutoff: number, signal: AbortSignal) {
    const query = new URLSearchParams({...this.binding, view_id:this.viewId, cutoff_seconds: String(cutoff)});
    const data = await requestJSON<Snapshot>('/api/playback/notes?' + query, {signal});
    signal.throwIfAborted();
    for (const start of data.cached_starts) this.cached.add(start);
    this.width = data.window_seconds;
    return data;
  }

  stop() {
    this.active?.abort();
    this.failed = false;
  }

  async advance(video: HTMLVideoElement) {
    const position = video.currentTime, duration = video.duration;
    if (!this.width || this.active || this.failed || video.paused || video.seeking ||
        !Number.isFinite(duration) || position >= duration || video.readyState < 2) return;
    const start = Math.floor(position / this.width) * this.width;
    if (this.cached.has(start)) return;
    const end = Math.min(start + this.width, duration);
    const captions = this.cues.filter(c => c.start < end && c.end > start && (!this.audio || c.end <= end))
      .map(c => ({start: Math.max(start, c.start), end: Math.min(end, c.end), text: c.text}));
    // A complete utterance only becomes evidence in the window where it finishes.
    const audio = this.audio && {...this.audio, cues:this.audio.cues.filter(c => c.end > start && c.end <= end)};
    const controller = new AbortController();
    this.active = controller;
    try {
      await Promise.all(this.pendingWatch.values());
      const frames = await sampleFrames(video.currentSrc, sampleTimes(start, end, captions), controller.signal);
      controller.signal.throwIfAborted();
      if (video.paused || video.seeking) return;
      // Once submitted, let this single paid request finish and cache it even if playback stops.
      await requestJSON('/api/playback/window', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...this.binding, view_id:this.viewId, position, duration, captions, frames, audio})});
      this.cached.add(start);
      this.updated();
    } catch (error) {
      if (!controller.signal.aborted) {
        this.failed = true;
        this.report(error instanceof Error ? error.message : '生成小记失败，暂停后重新播放可重试。');
      }
    } finally {
      this.active = undefined;
    }
  }
}
