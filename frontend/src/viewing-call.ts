import { format, uiFragment, uiText, type Copy } from './i18n';
import { requestJSON, ResponseError, type AnswerRequest, type AnswerResponse, type RoleSelection } from './api';
import { CallSession, ordinaryReply, type SpokenReply, type Turn } from './call/session';
import { setupAutoInterrupt } from './call/interrupt-setting';
import { acceptsAnswer } from './timeline';
import type { setupMicrophone } from './microphone';

type Reply = SpokenReply | AnswerResponse;
const replyPath = '/api/call/viewing-reply';
const missingReply = format('当前同看服务缺少通话回复接口。请重启 {0} 的同看服务后再拨打。', location.host);

async function checkViewingService(signal: AbortSignal) {
  // Multiple local servers can share dist/ while running different API versions.
  const response = await fetch('/openapi.json', {cache:'no-store', signal});
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
  const schema = await response.json();
  if (schema.paths && !schema.paths[replyPath]?.post) throw new Error(missingReply.zh);
}

type Position = Pick<AnswerRequest, 'video_id' | 'source_version' | 'method' | 'timeline_revision'>
  & {time: number; view_id?: string; ready: boolean};
type Options = {
  microphone: ReturnType<typeof setupMicrophone>;
  video: HTMLVideoElement;
  voice: () => string;
  role: () => RoleSelection | undefined;
  position: () => Position | undefined;
  recent: () => Turn[];
  onStart: () => void;
  onState: () => void;
  emotion: (value: string) => void;
  chatNotice: (value: Copy) => void;
  message: (who: 'assistant' | 'user', text: string, time: number, answer?: AnswerResponse) => HTMLElement;
};

export function setupViewingCall(opts: Options) {
  const panel = document.querySelector<HTMLElement>('#viewing-call')!;
  const companion = panel.closest<HTMLElement>('.companion')!;
  const start = document.querySelector<HTMLButtonElement>('#start-call')!;
  const exit = panel.querySelector<HTMLButtonElement>('#call-exit')!;
  const mute = panel.querySelector<HTMLButtonElement>('#call-mute')!;
  const interrupt = panel.querySelector<HTMLButtonElement>('#call-interrupt')!;
  const elapsed = panel.querySelector<HTMLElement>('#call-elapsed')!;
  const note = panel.querySelector<HTMLElement>('#call-notice')!;
  let session: CallSession<Reply> | undefined;
  let volume = 1;
  const autoInterrupt = setupAutoInterrupt(document.querySelector<HTMLInputElement>('#auto-interrupt')!,
    value => session?.setAutoInterrupt(value));
  let playback: {context: AudioContext; reference: MediaElementAudioSourceNode} | undefined;
  function filmPlayback() {
    // A media element can only be routed once. Its speaker path outlives individual calls.
    if (!playback) {
      const context = new AudioContext();
      const reference = context.createMediaElementSource(opts.video);
      reference.connect(context.destination);
      playback = {context, reference};
    }
    return {...playback, audible:!opts.video.paused && !opts.video.muted && opts.video.volume > 0};
  }
  let started: Position | undefined;
  let recognized: Position | undefined;
  let assistant: HTMLElement | undefined;
  let timer: number | undefined;

  function dial() {
    const role = opts.role();
    if (!role || session) return;
    opts.onStart();
    elapsed.textContent = '00:00';
    started = assistant = undefined;
    const name = role.overrides.name ?? role.name;
    const chat = ordinaryReply(role);
    session = new CallSession<Reply>(opts.microphone, async (text, history, signal) => {
      // Read playback time once, immediately after ASR, before the first model request.
      const end = recognized;
      if (!started || !end) return chat(text, history, signal);
      if (started.video_id !== end.video_id || started.source_version !== end.source_version ||
          started.view_id !== end.view_id || started.timeline_revision !== end.timeline_revision ||
          started.method !== end.method || end.time < started.time) throw new Error('播放位置已切换，请再说一次。');
      const playback = {request_id:crypto.randomUUID(), video_id:end.video_id, source_version:end.source_version,
        timeline_revision:end.timeline_revision, method:end.method, role, view_id:end.view_id,
        question:text, speech_start_seconds:started.time, cutoff_seconds:end.time};
      let result: Reply;
      try {
        result = await requestJSON<Reply>(replyPath, {method:'POST',
          headers:{'Content-Type':'application/json'}, body:JSON.stringify({playback, history, notes_ready:end.ready}), signal});
      } catch (error) {
        if (!signal.aborted && error instanceof ResponseError &&
            (error.status === 405 || (error.status === 404 && error.message === 'Not Found'))) {
          session?.hangup();
          opts.chatNotice(missingReply);
        }
        throw error;
      }
      signal.throwIfAborted();
      const now = opts.position();
      if (!now || now.view_id !== end.view_id || now.method !== end.method || now.video_id !== end.video_id ||
          now.source_version !== end.source_version || now.timeline_revision !== end.timeline_revision ||
          now.time < end.time || ('evidence' in result && !acceptsAnswer(playback, result, {...now, current_time:now.time}, false)))
        throw new Error('播放位置已切换，请再说一次。');
      return result;
    }, opts.voice, {
      state(state) {
        const active = state !== 'idle';
        panel.hidden = !active;
        companion.setAttribute('aria-labelledby', active ? 'buddy-name call-heading' : 'buddy-name conversation-heading');
        companion.classList.toggle('in-call', active);
        panel.dataset.state = state;
        if (state === 'recording') started = opts.position();
        if (state === 'connecting') exit.focus({preventScroll:true});
        if (state === 'listening' && timer === undefined) {
          const since = performance.now();
          timer = window.setInterval(() => {
            const seconds = Math.floor((performance.now() - since) / 1000);
            elapsed.textContent = [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2,'0')).join(':');
          }, 1000);
        }
        if (!active) {
          clearInterval(timer); timer = undefined;
          session = undefined;
          start.focus({preventScroll:true});
          const messages = document.getElementById('messages')!;
          messages.scrollTop = messages.scrollHeight;
        }
        const muted = session?.muted ?? false;
        mute.disabled = state === 'connecting';
        mute.setAttribute('aria-pressed', String(muted));
        uiText(mute.querySelector('span')!, muted ? '取消静音' : '静音');
        interrupt.disabled = !['transcribing','thinking','synthesizing','speaking'].includes(state);
        const labels = {idle:'', connecting:'正在连接麦克风…', listening:muted ? '麦克风已静音' : '正在听你说',
          recording:'你在说', transcribing:'正在识别语音…', thinking:format('{0}在想', name), synthesizing:'正在准备语音…', speaking:format('{0}在说', name)};
        uiText(panel.querySelector('#call-state')!, labels[state]);
        opts.onState();
      },
      message(who, text, reply) {
        if (who === 'user') recognized = opts.position();
        const row = opts.message(who, text, recognized?.time ?? 0, reply && 'evidence' in reply ? reply : undefined);
        if (who === 'assistant') assistant = row;
      },
      interrupted() {
        if (!assistant) return;
        assistant.dataset.interrupted = 'true';
        assistant.querySelector('.message-meta')!.append(uiFragment(' · 未播完'));
      },
      emotion: opts.emotion,
      notice(text) {
        const message = text === missingReply.zh ? missingReply : text;
        if (!session) { opts.chatNotice(message); return; }
        note.hidden = !text;
        uiText(note, message);
      },
    }, filmPlayback);
    session.setVolume(volume);
    session.setAutoInterrupt(autoInterrupt.checked);
    void session.connect(opts.recent(), checkViewingService);
  }
  start.addEventListener('click', dial);
  exit.addEventListener('click', () => session?.hangup());
  interrupt.addEventListener('click', () => session?.interrupt());
  mute.addEventListener('click', () => session?.toggleMute());
  return {
    setVolume(level: number) {
      volume = level;
      session?.setVolume(level);
    },
    get active() { return !!session; },
    get poseState() { return session?.muted && session.state === 'listening' ? 'idle' : session?.state ?? 'idle'; },
    get speaking() { return session?.state === 'speaking'; },
    mouthOpening: () => session?.mouthOpening() ?? 0,
    reset: () => session?.resetConversation(opts.recent),
    hangup: () => session?.hangup(),
  };
}
