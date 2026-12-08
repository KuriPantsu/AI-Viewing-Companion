import './style.css';
import { PlaybackNotebook, type FilmAudio } from './playback-notes';
import type { Subtitle } from './subtitles';
import { BrowserPlayer } from './player';
import { setupWhaleAvatar } from './whale-avatar';
import { setupPlayerPet } from './player-pet';
import { downloadBiliVideo, downloadSize } from './bilibili';
import { setupPersonaEditor } from './persona';
import { ask, requestJSON, ResponseError, type AnswerResponse, type Demo, type Evidence, type Method, type RoleSelection, type SceneComment, type ServiceStatus } from './api';
import { readNotes, type Note } from './notes';
import { sourcePopover } from './source-popover';
import { acceptsAnswer } from './timeline';
import { setupViewingCall } from './viewing-call';
import type { Turn } from './call/session';
import { VoiceIO } from './voice';
import { setupMicrophone } from './microphone';
import { drawInputWaveform } from './input-waveform';
import { setupVideoVolume, setupVoiceVolume } from './volume';
import { decodeSubtitles, dialogueClips, matchVideo, parseSubtitles, subtitleClips, webVtt } from './subtitles';
import { digest, fileKey, readMaterials, saveMaterials, type FilmBinding, type FilmMaterials, type ViewingPreference } from './local-library';

import { format, label, setupLanguage, uiText, uiAttribute, uiButtonLabel, type Copy } from './i18n';
import { setupApiKey } from './api-key';

const apiKey = setupApiKey('/api/status', status => {
  if (!serviceStatus) { void connect(); return; }
  applyServiceStatus(status);
  renderVoice();
});
setupLanguage();

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element: ${id}`);
  return element as T;
}
function clock(seconds: number, tenths = false): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor(total / 60) % 60).padStart(2, '0');
  const fraction = tenths ? Math.floor(seconds * 10) % 10 : 0;
  return `${hours ? hours + ':' : ''}${minutes}:${String(total % 60).padStart(2, '0')}${fraction ? '.' + fraction : ''}`;
}
function node(tag: string, className: string, text = ''): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}
function uiNode(tag: string, className: string, text: Copy): HTMLElement {
  const element = node(tag, className);
  uiText(element, text);
  return element;
}
function notice(text: Copy = ''): void {
  uiText(el('notice'), text);
  el('notice').hidden = !text;
}

const player = new BrowserPlayer(el<HTMLVideoElement>('video'));
const video = player.element;
const updatePetRole = setupPlayerPet(el('avatar'), el('pet-toggle'), el('pet-layer'), video);
const companion = document.querySelector<HTMLElement>('.companion')!;
new ResizeObserver(([screen]) => {
  companion.style.setProperty('--screen-height', `${screen.contentRect.height}px`);
}).observe(document.querySelector('.screen-wrap')!);
const input = el<HTMLTextAreaElement>('question');
const send = el<HTMLButtonElement>('send');
const startCall = el<HTMLButtonElement>('start-call');
const methodSelect = el<HTMLSelectElement>('method');
const recordButton = el<HTMLButtonElement>('record');
const waveform = el<HTMLCanvasElement>('input-waveform');
const prepareButton = el<HTMLButtonElement>('prepare');
const prepareMore = el<HTMLButtonElement>('prepare-more');
const fileInput = el<HTMLInputElement>('file-input');
const transcript = el('transcript');
const messages = el('messages');
const settings = el('settings');
const autoComment = el<HTMLInputElement>('auto-comment');
const suggestions = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-question]'));
const checkpoints = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-seek]'));

let demo: Demo | null = null;
let source = { video_id: '', source_version: '', kind: 'demo' as 'demo' | 'local' };
type LocalFilm = FilmMaterials & { media: File | string; title: string; selection: string; visionTrial?: boolean; biliKey?: string; tags?: string[] };
type CastView = { id:string; mode:'story'|'fan'; automatic:'story'|'fan'; reason:string; series:string; season:number; episode:number|null; tags:string[] };
let castView: CastView | undefined;
let profileStatus: Copy = '';
const modeChoice = el<HTMLSelectElement>('view-mode');
function showCastSettings() {
  const view = castView;
  if (!view || !localFilm) return;
  uiText(el('view-toggle'), format('{0} · {1}', label(view.mode === 'story' ? '追番' : '同好'),
    label((localFilm.viewing?.mode ?? 'auto') === 'auto' ? '自动' : '手动')));
  modeChoice.value = localFilm.viewing?.mode ?? 'auto';
  el<HTMLInputElement>('view-series').value = view.series;
  el<HTMLInputElement>('view-season').value = String(view.season);
  el<HTMLInputElement>('view-number').value = view.episode ? String(view.episode) : '';
  uiText(el('view-reason'), format('自动判断为{0} · {1}', label(view.automatic === 'fan' ? '同好' : '追番'), label(view.reason)));
  el('view-episode').hidden = view.mode === 'fan';
  el('view-tags').textContent = view.tags.length ? view.tags.join(' · ') : '';
  uiText(el('view-profiles'), profileStatus);
}
let localFilm: LocalFilm | null = null;
function supportsNotes(film: LocalFilm | null) {
  return !!film && (film.media instanceof File || !!film.biliKey);
}
const networkForm = el<HTMLFormElement>('network-open');
const networkUrl = el<HTMLInputElement>('network-url');
const downloadFeedback = el('download-feedback');
const downloadBar = el<HTMLProgressElement>('download-bar');
const downloadAmount = el('download-size');
const downloadLabel = el('network-status');
let downloadJob: AbortController | undefined;
let downloadDismiss: number | undefined;
networkForm.addEventListener('toggle', () => {
  const host = networkForm.matches(':popover-open') ? networkForm : el('download-slot');
  host.append(downloadFeedback);
});
const embeddedButton = el<HTMLButtonElement>('read-embedded');
const exportCaptions = el<HTMLAnchorElement>('export-captions');
const audioButton = el<HTMLButtonElement>('transcribe-film');
const audioEngine = el<HTMLSelectElement>('audio-engine');
const audioExport = el<HTMLAnchorElement>('export-audio');
let audioJob: AbortController | undefined;
let filmAudio: FilmAudio | undefined;
let audioBinding: FilmBinding | undefined;
let audioHash = '';
let captionData = {version:'picture-v1', cues:[] as Subtitle[]};
let notebookRevision = 0;
let scanning: AbortController | undefined;
let visionStarted = false;
let notebook: PlaybackNotebook | undefined;
let notebookInitError: Copy = '';
let loadingCaptions = false;
let fileRevision = 0;
let subtitleRevision = 0;
let subtitleTrack: HTMLTrackElement | null = null;
const subtitleOffset = el<HTMLInputElement>('sub-offset');
let resumeTime = 0;
const playbackKey = 'viewing-companion.local-playback';
let timelineRevision = 0;
let pending: AbortController | null = null;
let commentRequest: AbortController | null = null;
let lastPlayingTime: number | null = null;
const deliveredComments = new Set<string>();
const fanCommentTimes = new Map<string, number[]>();
let preparing: AbortController | null = null;
let notesRequest: AbortController | null = null;
let nextNotesAt = 0;
let serviceStatus: ServiceStatus | null = null;
const microphone = setupMicrophone(el<HTMLSelectElement>('microphone'), settings);
const voice = new VoiceIO(renderVoice, notice, microphone,
  stream => drawInputWaveform(waveform, stream));
let role: RoleSelection | undefined;
let roleRevision = 0;
function buddyName(): string { return role?.overrides.name ?? role?.name ?? '陪看伙伴'; }
const viewingCall = setupViewingCall({
  microphone, video, voice: () => el<HTMLSelectElement>('voice').value, role: () => role,
  position: () => player.ready && !video.seeking ? {...noteSource(), time:player.time,
    method:method(), timeline_revision:timelineRevision, view_id:method() === 'V' ? notebook?.viewId : undefined,
    ready:questionSourceReady()} : undefined,
  recent: () => {
    const turns: Turn[] = [];
    for (const item of transcript.querySelectorAll<HTMLElement>('.message')) {
      if (item.dataset.card !== String(roleRevision) || Number(item.dataset.cutoff) > player.time) continue;
      const text = item.querySelector('.message-text')!.textContent!.slice(0,1000);
      if (item.classList.contains('user')) turns.push({user:text});
      else if (!item.classList.contains('comment') && !item.dataset.interrupted && turns.length)
        turns[turns.length - 1].assistant = text;
    }
    return turns.slice(-3);
  },
  onStart: () => { cancelComment(); voice.cancel(); notice(); },
  onState: renderVoice, emotion, chatNotice:notice, message:addMessage,
});
const refreshWhale = setupWhaleAvatar(el('avatar'), () => viewingCall.active ? viewingCall.mouthOpening() : voice.mouthOpening());
setupVideoVolume(video);
setupVoiceVolume(level => {
  voice.setVolume(level);
  viewingCall.setVolume(level);
});
const refreshRoles = setupPersonaEditor((next, message) => {
  const changed = JSON.stringify(role) !== JSON.stringify(next);
  role = next;
  const avatar = el('avatar');
  avatar.dataset.role = role?.name ?? '';
  updatePetRole();
  refreshWhale();
  for (const id of ['buddy-name', 'settings-persona']) {
    if (role) el(id).textContent = buddyName();
    else uiText(el(id), '陪看伙伴');
  }
  if (message) notice(message);
  uiButtonLabel(startCall, format('和{0}通话', buddyName() === '肥宅鱼' ? '大肥鱼' : role ? buddyName() : label('陪看伙伴')));
  if (!changed) return;
  roleRevision++;
  viewingCall.hangup();
  cancelComment();
  if (pending) {
    pending.abort();
    pending = null;
    const last = transcript.lastElementChild;
    if (last?.classList.contains('user')) last.append(uiNode('p', 'message-meta', '已因更换人设取消'));
  }
  voice.cancel();
  emotion('idle');
});

function method(): Method { return methodSelect.value as Method; }
function usesAudioText() {
  return ['B', 'C'].includes(method()) && filmAudio?.state === 'speech' && (!localFilm?.binding || localFilm.subtitleBinding);
}
function noteSource() {
  if (method() === 'V' && notebook) return notebook.binding;
  if (usesAudioText()) return audioBinding ?? {video_id:'asr-' + localFilm!.selection, source_version:audioHash};
  return source;
}
async function configureNotebook(film: LocalFilm, version: string, captions: Subtitle[]) {
  captionData = {version, cues:captions};
  const revision = ++notebookRevision;
  notebookInitError = '';
  const audio = filmAudio;
  audioBinding = undefined;
  const edition = audio ? 'audio1-' + await digest(JSON.stringify([version, audioHash])) : version;
  if (revision !== notebookRevision || localFilm?.selection !== film.selection) return;
  let view: CastView;
  try {
    view = await requestJSON<CastView>('/api/playback/view', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({video_id:film.selection, source_version:edition, title:film.title, bili_key:film.biliKey, ...localFilm.viewing})});
  } catch (error) {
    if (revision !== notebookRevision) return;
    notebook?.stop();
    notebook = undefined;
    castView = undefined;
    el('view-toggle').hidden = true;
    notebookInitError = error instanceof ResponseError && [404, 405].includes(error.status)
      ? '当前端口的后端缺少观影小记接口。更新并重启同看服务后，可在这里重试。'
      : format('小记初始化失败。{0}', label(error instanceof Error ? error.message : '请检查本地服务连接。'));
    if (method() === 'V') {
      invalidateTimeline(true);
      void refreshNotes();
    }
    return;
  }
  if (revision !== notebookRevision || localFilm?.selection !== film.selection) return;
  if (notebook && notebook.binding.source_version !== edition && method() === 'V') invalidateTimeline(true);
  notebook?.stop();
  const next: PlaybackNotebook = new PlaybackNotebook(
    {video_id: film.selection, source_version: edition}, captions,
    () => { if (notebook === next && method() === 'V') void refreshNotes(); },
    message => { if (notebook === next && method() === 'V') notice(message); }, audio, view.id, player.time || 0);
  notebook = next;
  castView = view;
  profileStatus = view.mode === 'fan' && view.tags.length ? '正在查询标签中的人物…' : '';
  if (!el('view-options').matches(':popover-open')) showCastSettings();
  el('view-toggle').hidden = method() !== 'V';
  if (profileStatus) void requestJSON<{name:string}[]>('/api/playback/view/' + view.id + '/profiles')
    .then(rows => {
      if (notebook !== next) return;
      profileStatus = rows.length ? format('人物资料 · {0}', rows.map(r => r.name).join('、')) : '暂无可确认的人物资料';
      uiText(el('view-profiles'), profileStatus);
    }).catch(() => { if (notebook === next) uiText(el('view-profiles'), '人物资料暂未取得'); });
  if (player.ready && method() === 'V') void refreshNotes();
  if (audio?.cues.length && (!localFilm?.binding || localFilm.subtitleBinding)) {
    const label = audio.engine === 'deepseek' ? 'DeepSeek 分段原声转写' : '原声自动转写';
    try {
      const binding = await bindSubtitles(film, audio.cues, player.duration, label, captions);
      if (revision === notebookRevision) audioBinding = binding;
    } catch { /* 图文小记仍使用原始证据，B/C 就绪状态由 audioBinding 控制。 */ }
  }
}
function showNotebookMode() {
  const enabled = method() === 'V';
  el('view-toggle').hidden = !enabled || !castView;
  prepareButton.hidden = !!localFilm?.visionTrial || enabled;
  if (!enabled) {
    if (usesAudioText()) uiText(el('source-help'), audioBinding
      ? (captionData.cues.length ? '问答结合原声转写和字幕理解对白' : '问答使用原声转写')
      : '对白资料未关联到 B/C，可使用图文模式');
    return;
  }
  const subs = localFilm?.subtitle?.name;
  const dialogue = filmAudio?.state === 'speech' ? (subs ? '结合原声转写和字幕理解对白 · ' : '使用原声转写 · ') : '';
  uiText(el('source-help'), format('{0}{1}{2}', label(dialogue), subs ? subs + ' · ' : '', label('播放时将本段画面和文字发给 DeepSeek')));
  uiText(el('welcome-text'), '一起看吧，想聊的时候叫我。');
}
function advanceNotebook() {
  if (method() === 'V' && serviceStatus?.api_key_configured && !loadingCaptions && !scanning && !audioJob) void notebook?.advance(video);
}
function memoryLabel(value: Method) { return value === 'C' ? '事件记忆' : '摘要'; }
function questionSourceReady(): boolean {
  return !!serviceStatus && !audioJob && (!usesAudioText() || !!audioBinding) &&
    (method() !== 'V' || (!!notebook && !loadingCaptions)) && player.ready && !video.seeking && !pending && !preparing;
}
function canAsk(): boolean {
  return !viewingCall.active && questionSourceReady() && !['permission', 'recording', 'transcribing'].includes(voice.state);
}
function updateControls(): void {
  const ready = canAsk();
  startCall.disabled = !role || !serviceStatus?.api_key_configured || !serviceStatus.ffmpeg_available || !!pending;
  el<HTMLSelectElement>('microphone').disabled = viewingCall.active;
  const draft = input.value.trim();
  send.disabled = voice.state === 'recording' ? !questionSourceReady() : !ready || !draft || draft.length > input.maxLength;
  for (const button of suggestions) button.disabled = !ready;
  recordButton.disabled = voice.state !== 'recording' && (!serviceStatus?.api_key_configured || !serviceStatus.ffmpeg_available ||
    !player.ready || video.seeking || !!pending || !!preparing || voice.state === 'transcribing');
  prepareButton.disabled = !ready || method() === 'mock' || !serviceStatus?.api_key_configured;
  prepareMore.disabled = prepareButton.disabled;
  el<HTMLButtonElement>('import-clips').disabled = !player.ready;
  el<HTMLButtonElement>('load-subs').disabled = !player.ready;
  embeddedButton.disabled = audioButton.disabled = !player.ready;
  el('thinking').hidden = !pending;
}
function renderVoice(): void {
  const state = voice.state;
  const avatar = el('avatar');
  avatar.dataset.speaking = String(viewingCall.speaking || state === 'speaking');
  avatar.dataset.voiceState = viewingCall.active ? viewingCall.poseState : state;
  const labels = {
    idle: '语音输入就绪', permission: '正在请求麦克风权限…', recording: '正在录音',
    transcribing: '正在识别语音…', synthesizing: '正在合成语音…', speaking: '正在朗读',
  };
  let label: string = labels[state];
  if (serviceStatus && !serviceStatus.api_key_configured) label = '语音功能需要 API Key。';
  else if (!serviceStatus) label = '正在连接语音';
  else if (!serviceStatus.ffmpeg_available && state === 'idle') label = '录音需要 FFmpeg，可先打字提问';
  uiText(el('voice-state'), label);
  el('configure-key').hidden = !serviceStatus || serviceStatus.api_key_configured;
  el('voice-state').classList.toggle('sr-only', state === 'idle' && !!serviceStatus?.api_key_configured && serviceStatus.ffmpeg_available);
  uiText(el('mic-used'), voice.inputLabel ? format('最近录音设备 · {0}', voice.inputLabel) : '');
  el('active-mic').textContent = voice.inputLabel;
  el('active-mic').hidden = state !== 'recording';
  const recording = state === 'recording';
  const preparingMic = state === 'permission';
  startCall.hidden = preparingMic || recording || state === 'transcribing';
  waveform.hidden = !recording;
  input.readOnly = voice.sendingRecording;
  uiButtonLabel(recordButton, recording ? '停止录音并转为文字' : preparingMic ? '等待麦克风就绪' : '语音输入');
  recordButton.querySelector('use')!.setAttribute('href', recording ? '/ui-icons.svg#stop' : '/ui-icons.svg#mic');
  uiButtonLabel(send, recording ? '识别并发送' : '发送问题');
  if (preparingMic) recordButton.setAttribute('aria-disabled', 'true');
  else recordButton.removeAttribute('aria-disabled');
  recordButton.classList.toggle('recording', recording);
  const stopVoice = el<HTMLButtonElement>('stop-voice');
  uiButtonLabel(stopVoice, recording || preparingMic ? '取消录音' : state === 'transcribing' ? '取消识别' : '停止语音');
  stopVoice.hidden = state === 'idle';
  updateControls();
}
function emotion(state: string): void {
  const labels: Record<string, string> = { idle: '待机', thinking: '思考中', happy: '开心', doubtful: '疑惑', surprised: '惊讶', sad: '难过' };
  el('avatar').dataset.emotion = state;
  uiText(el('companion-state'), labels[state] ?? labels.idle);
}
function evidenceDetail(evidence: Evidence): HTMLElement {
  const detail = node('details', 'evidence');
  if (evidence.origin) {
    detail.append(uiNode('summary', '', evidence.origin.startsWith('https://') ? '查看角色资料来源' : format('查看前集记录 · {0}', evidence.origin)),
      node('p', '', evidence.text));
    if (evidence.origin.startsWith('https://')) {
      const link = document.createElement('a');
      uiText(link, '打开资料原页');
      link.href = evidence.origin; link.target = '_blank'; link.rel = 'noopener';
      detail.append(link);
    } else detail.append(node('p', '', clock(evidence.start_seconds) + '–' + clock(evidence.end_seconds)));
    return detail;
  }
  const interval = `${clock(evidence.start_seconds, true)}–${clock(evidence.end_seconds, true)}`;
  const jump = uiNode('button', '', format('跳到 {0}', clock(evidence.end_seconds, true)));
  jump.addEventListener('click', () => seek(evidence.end_seconds));
  detail.append(uiNode('summary', '', format('查看片段 · {0}', interval)), node('p', '', evidence.text), jump);
  return detail;
}
function replySource(evidence: Evidence): HTMLElement {
  const entry = node('section', 'source-entry');
  const meta = node('div', 'source-meta');
  const interval = `${clock(evidence.start_seconds, true)}–${clock(evidence.end_seconds, true)}`;
  const fact = evidence.text.match(/（(原声|字幕|画面注释|画面)：([\s\S]+)）$/u);
  let label = fact?.[1] ?? (evidence.evidence_id.startsWith('moment-') ? '观影小记' : '视频片段');
  if (evidence.origin?.startsWith('https://')) {
    label = '角色资料';
    const link = document.createElement('a');
    uiText(link, '打开原页 ↗');
    link.href = evidence.origin;
    link.target = '_blank';
    link.rel = 'noopener';
    meta.append(link);
  } else if (evidence.origin) {
    label = '前集记录';
    meta.append(node('span', '', evidence.origin + ' · ' + interval));
  } else {
    const jump = node('button', 'source-time', interval);
    uiAttribute(jump, 'aria-label', format('回看片段 {0}', interval));
    jump.addEventListener('click', () => {
      entry.closest<HTMLElement>('[popover]')?.hidePopover();
      seek(evidence.start_seconds);
    });
    meta.append(jump);
  }
  meta.prepend(uiNode('span', 'source-kind', label));
  const full = evidence.text.trim();
  const first = fact?.[2] ?? full.split('\n', 1)[0];
  const excerpt = first.length > 120 ? first.slice(0, 120) + '…' : first;
  entry.append(meta, node('p', 'source-excerpt', excerpt));
  if (excerpt !== full) {
    const detail = node('details', 'source-original');
    const remaining = full.startsWith(excerpt + '\n') ? full.slice(excerpt.length).trim() : full;
    detail.append(uiNode('summary', '', '查看原文'), node('p', '', remaining));
    entry.append(detail);
  }
  return entry;
}
function addMessage(role: 'user' | 'assistant' | 'comment', text: string, cutoff: number, answer?: AnswerResponse): HTMLElement {
  const article = node('article', role === 'comment' ? 'message assistant comment' : `message ${role}`);
  article.dataset.cutoff = String(cutoff);
  article.dataset.card = String(roleRevision);
  const speaker = role === 'user' ? label('你') : buddyName();
  article.append(uiNode('p', 'message-meta', format('{0}{1} · {2}', speaker, role === 'comment' ? format(' · {0}', label('主动评论')) : '', clock(cutoff, true))), node('p', 'message-text', text));
  if (answer) {
    if (answer.answerability === 'uncertain') article.append(uiNode('span', 'uncertain', '目前只是推测'));
    if (answer.provider === 'persona') article.append(uiNode('span', 'message-meta', '来自角色卡'));
  }
  if (role !== 'user') {
    const read = uiNode('button', 'read-aloud', '朗读');
    read.addEventListener('click', () => {
      player.pause();
      void voice.speak(text, el<HTMLSelectElement>('voice').value);
    });
    const actions = node('div', 'reply-actions');
    actions.append(read);
    if (answer?.evidence.length) actions.append(sourcePopover(answer.evidence.map(replySource)));
    article.append(actions);
  }
  if (answer?.processed_until != null && !localFilm?.visionTrial && answer.method !== 'V') article.append(uiNode('p', 'message-meta', format('{0} · {1}', answer.method, format('{0}覆盖至 {1}', label(memoryLabel(answer.method)), clock(answer.processed_until)))));
  el('welcome').hidden = true;
  transcript.append(article);
  messages.scrollTop = messages.scrollHeight;
  return article;
}

function renderNotes(notes: Note[], coverage: Copy = '', empty: Copy = '当前还没有可用小记。', remaining = 0): void {
  uiText(el('coverage'), coverage);
  prepareMore.hidden = !remaining;
  uiText(el('memory-count'), {zh: notes.length + ' 条', en: notes.length + (notes.length === 1 ? ' note' : ' notes')});
  const list = el('memory-list');
  const expanded = new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>('.note-clips[open]'), group => group.dataset.note));
  list.replaceChildren(...notes.map(note => {
    const row = node('div', 'memory-row');
    const content = node('div', 'memory-content');
    content.append(node('p', '', note.text));
    const clips = note.evidence ?? [];
    if (clips.length === 1) content.append(evidenceDetail(clips[0]));
    if (clips.length > 1) {
      const group = document.createElement('details');
      group.className = 'note-clips';
      group.dataset.note = JSON.stringify([note.label, note.at, note.text]);
      group.open = expanded.has(group.dataset.note);
      group.append(uiNode('summary', '', format('查看片段（{0}）', clips.length)));
      for (const clip of clips) {
        if (clip.origin) { group.append(evidenceDetail(clip)); continue; }
        const interval = `${clock(clip.start_seconds, true)}–${clock(clip.end_seconds, true)}`;
        const jump = node('button', '', interval);
        const target = format('跳到 {0}', clock(clip.end_seconds, true));
        uiAttribute(jump, 'title', target);
        uiAttribute(jump, 'aria-label', format('{0}，{1}', interval, target));
        jump.addEventListener('click', () => seek(clip.end_seconds));
        const entry = node('div', 'note-clip');
        entry.append(jump, node('span', '', clip.text));
        group.append(entry);
      }
      content.append(group);
    }
    row.append(uiNode('span', 'memory-kind', note.label), content, node('time', 'memory-time', clock(note.at)));
    return row;
  }));
  if (!notes.length && empty) el('memory-list').append(uiNode('p', 'empty-memory', empty));
}
async function refreshNotes(): Promise<void> {
  if (!serviceStatus || !source.video_id || !player.ready || video.seeking) return;
  notesRequest?.abort();
  nextNotesAt = Infinity;
  const currentMethod = method();
  if (source.kind === 'local' && currentMethod === 'mock' && !localFilm?.visionTrial) {
    renderNotes([], '', '本地视频导入资料后，可切换到摘要问答或事件记忆。');
    return;
  }
  const controller = new AbortController();
  notesRequest = controller;
  try {
    if (currentMethod === 'V') {
      if (!notebook) {
        renderNotes([], '', notebookInitError || '正在读取这部视频的资料…');
        if (notebookInitError) {
          const retry = uiNode('button', 'retry', '重试初始化');
          retry.addEventListener('click', () => {
            if (!localFilm) return;
            void configureNotebook(localFilm, captionData.version, captionData.cues);
            void refreshNotes();
          });
          el('memory-list').append(retry);
        }
        return;
      }
      const cutoff = player.time;
      const data = await notebook.read(cutoff, controller.signal);
      if (controller.signal.aborted) return;
      const latest = data.records.at(-1);
      if (castView?.mode === 'fan' && latest?.quip && cutoff - latest.end < 2 && lastPlayingTime !== null && notebook.finished(latest.start)) {
        const branch = timelineRevision;
        const allowed = () => !viewingCall.active && autoComment.checked && !video.paused && !video.seeking && !document.hidden &&
          !pending && timelineRevision === branch && player.time >= latest.end;
        const key = JSON.stringify([castView.id, latest.id]);
        const times = fanCommentTimes.get(castView.id) ?? [];
        if (allowed() && voice.state === 'idle' && !deliveredComments.has(key) && times.every(t => Math.abs(t - latest.end) >= 35)) {
          deliveredComments.add(key);
          fanCommentTimes.set(castView.id, [...times, latest.end]);
          addMessage('comment', latest.quip, latest.end);
          if (el<HTMLInputElement>('auto-speak').checked) void voice.speak(latest.quip, el<HTMLSelectElement>('voice').value, {commentAllowed:allowed});
        }
      }
      renderNotes(data.records.map(r => {
        const speech = r.audio?.engine === 'deepseek' ? 'DeepSeek 分段原声转写' : '原声转写';
        const evidence = [
          ...(r.audio?.cues ?? []).map(c => ({...c, source:speech})),
          ...r.captions.map(c => ({...c, source:'字幕'})),
        ].sort((a, b) => a.start - b.start || a.end - b.end);
        return {label:'陪看', text:r.note, at:r.end, evidence:evidence.map(c => ({
          evidence_id:r.id, start_seconds:c.start, end_seconds:c.end, text:c.source + ' · ' + c.text,
        }))};
      }), '',
        serviceStatus.api_key_configured ? '每看完一小段，小记就会出现在这里。' : '在设置中配置 DeepSeek 后，播放时会自动记小记。');
      nextNotesAt = Math.min(player.duration, (Math.floor(cutoff / data.window_seconds) + 1) * data.window_seconds);
      if (cutoff >= player.duration) nextNotesAt = Infinity;
      if (player.time >= nextNotesAt) void refreshNotes();
      advanceNotebook();
      return;
    }
    if (localFilm?.visionTrial) {
      const data = await requestJSON<{ records: {id:string; start:number; end:number; note:string; visual:string;
        captions:{id:number; text:string}[]; voices:{id:number; speaker:string|null; reason:string}[]}[];
        waiting:boolean; error:string|null; next_update_at:number|null }>(
        `/api/screenings/${source.video_id}/notes?cutoff_seconds=${player.time}`, {signal:controller.signal});
      if (controller.signal.aborted) return;
      const notes = data.records.map(r => {
        const dialogue = r.captions.map(c => {
          const voice = r.voices.find(v => v.id === c.id);
          return `「${c.text}」 · ${voice?.speaker ?? '说话人未确认'}`;
        });
        return {label:'陪看', text:r.note, at:r.end, evidence:[{evidence_id:r.id, start_seconds:r.start,
          end_seconds:r.end, text:[r.visual, ...dialogue].join('\n')}]};
      });
      renderNotes(notes, data.error ?? (data.waiting && visionStarted ? '正在看这一段…' : ''),
        visionStarted ? '看完第一小段，小记就会出现在这里。' : '播放后自动记录。');
      nextNotesAt = data.next_update_at ?? Infinity;
      if (player.time >= nextNotesAt) void refreshNotes();
      else if (data.waiting && visionStarted && !data.error)
        window.setTimeout(() => { if (!controller.signal.aborted) void refreshNotes(); }, 1000);
      return;
    }
    const result = await readNotes(noteSource(), currentMethod, player.time, controller.signal);
    if (controller.signal.aborted) return;
    let coverage: Copy = result.coverage == null ? '' : format('{0}覆盖至 {1}', label(memoryLabel(currentMethod)), clock(result.coverage, true));
    if (result.remaining) coverage = format('{0} · {1}', coverage, format('{0} 段待处理', result.remaining));
    else if (result.coverage !== null && result.next === null && result.coverage < player.duration) coverage = format('{0} · {1}', coverage, label('已到导入资料末尾'));
    const needsMaterial = source.kind === 'local' && !localFilm?.binding && !usesAudioText();
    const empty = needsMaterial && currentMethod !== 'mock' && result.coverage == null
      ? '点播放器下方的“加载字幕”或“导入片段资料”，就可以聊这一集。' : '当前进度还没有小记。';
    renderNotes(result.notes, coverage, empty, result.remaining);
    nextNotesAt = result.next ?? Infinity;
    // The video may have crossed another boundary while this read was in flight.
    if (player.time >= nextNotesAt) void refreshNotes();
    else if (result.remaining && (preparing || pending)) {
      window.setTimeout(() => { if (!controller.signal.aborted) void refreshNotes(); }, 1000);
    }
  } catch {
    if (controller.signal.aborted) return;
    renderNotes([], '', '小记读取失败。');
    const retry = uiNode('button', 'retry', '重新读取');
    retry.addEventListener('click', () => void refreshNotes());
    el('memory-list').append(retry);
  }
}
function invalidateTimeline(clear = false): void {
  notebook?.stop();
  timelineRevision++;
  cancelComment();
  pending?.abort();
  pending = null;
  preparing?.abort();
  preparing = null;
  notesRequest?.abort();
  nextNotesAt = 0;
  voice.cancel();
  emotion('idle');
  for (const item of Array.from(transcript.children) as HTMLElement[]) {
    if (clear || Number(item.dataset.cutoff) > player.time) item.remove();
  }
  viewingCall.reset();
  el('welcome').hidden = !!transcript.childElementCount;
  renderNotes([], '', '');
  updateControls();
}

function cancelComment(): void {
  commentRequest?.abort();
  commentRequest = null;
  voice.cancelComment();
}

async function onCommentTime(): Promise<void> {
  if (video.paused || video.seeking || lastPlayingTime === null) return;
  const previous = lastPlayingTime;
  const time = player.time;
  lastPlayingTime = time;
  const cue = demo?.comment_cue;
  if (!cue || source.kind !== 'demo' || previous >= cue.at || time < cue.at) return;
  const branch = timelineRevision;
  const key = JSON.stringify([source.video_id, source.source_version, cue.id]);
  const eligible = () => !viewingCall.active && autoComment.checked && !video.paused && !video.seeking && !video.ended &&
    !document.hidden && !pending && !preparing && timelineRevision === branch && player.time >= cue.at;
  if (!eligible() || voice.state !== 'idle' || deliveredComments.has(key) || commentRequest) return;
  const controller = new AbortController();
  commentRequest = controller;
  try {
    const result = await requestJSON<SceneComment>('/api/comments', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, signal: controller.signal,
      body: JSON.stringify({video_id: source.video_id, source_version: source.source_version, cue_id: cue.id,
        cutoff_seconds: time, method: method(), role}),
    });
    if (controller.signal.aborted || !eligible() || voice.state !== 'idle' ||
        result.cue_id !== cue.id || result.available_at !== cue.at) return;
    // Keep delivery history separate from visible chat, which is trimmed on rewind.
    deliveredComments.add(key);
    addMessage('comment', result.text, cue.at);
    emotion(result.emotion);
    if (el<HTMLInputElement>('auto-speak').checked && serviceStatus?.api_key_configured) {
      void voice.speak(result.text, el<HTMLSelectElement>('voice').value, {commentAllowed: eligible});
    }
  } catch (error) {
    if (!controller.signal.aborted && eligible()) notice(error instanceof Error ? error.message : '这次主动评论暂时无法生成。');
  } finally {
    if (commentRequest === controller) commentRequest = null;
  }
}
function updateTime(): void {
  const time = player.time;
  if (method() === 'V') notebook?.confirmPlayed(video);
  el('current-time').textContent = el('chat-cutoff').textContent = clock(time, video.paused);
  el('total-time').textContent = clock(player.duration || (source.kind === 'demo' ? demo?.duration_seconds ?? 0 : 0));
  uiText(el('playback-state'), video.error ? '加载失败' : video.seeking ? '正在跳转' : video.ended ? '已看完' : video.paused ? '已暂停' : '播放中');
  el('playback-state').dataset.playing = String(!video.paused && !video.seeking && !video.error && !video.ended);
  for (const [index, button] of checkpoints.entries()) {
    const next = checkpoints[index + 1];
    const current = time >= Number(button.dataset.seek) && (!next || time < Number(next.dataset.seek));
    button.setAttribute('aria-current', current ? 'step' : 'false');
    button.disabled = !player.ready;
  }
  updateControls();
  if (time >= nextNotesAt) void refreshNotes();
  advanceNotebook();
}
function seek(seconds: number): void {
  player.pause();
  player.seek(seconds);
}
async function submitQuestion(question: string, speechEndedAt?: number): Promise<void> {
  if (!question || !canAsk()) return;
  if (question.length > input.maxLength) {
    notice(format('问题超过 {0} 字，请精简后再发送。', input.maxLength));
    return;
  }
  player.pause();
  voice.cancel();
  notice();
  const request = {
    request_id: crypto.randomUUID(), video_id: noteSource().video_id, source_version: noteSource().source_version,
    timeline_revision: timelineRevision, cutoff_seconds: player.time, question, method: method(), role,
    view_id: method() === 'V' ? notebook?.viewId : undefined,
  };
  const controller = new AbortController();
  pending = controller;
  if (request.method !== 'mock') void refreshNotes();
  input.value = '';
  emotion('thinking');
  updateControls();
  addMessage('user', question, request.cutoff_seconds);
  try {
    const answer = await ask(request, controller.signal);
    if (!acceptsAnswer(request, answer, { ...noteSource(), timeline_revision: timelineRevision, current_time: player.time }, controller.signal.aborted)) return;
    addMessage('assistant', answer.answer, request.cutoff_seconds, answer);
    emotion(answer.emotion);
    if (video.paused && el<HTMLInputElement>('auto-speak').checked && serviceStatus?.api_key_configured) {
      void voice.speak(answer.answer, el<HTMLSelectElement>('voice').value, {onPlaying: () => {
        if (speechEndedAt !== undefined) uiText(el('voice-state'), format('正在朗读 · 语音响应 {0} 秒', ((performance.now() - speechEndedAt) / 1000).toFixed(1)));
      }});
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      emotion('idle');
      notice(error instanceof Error ? error.message : '回答失败，请重试。');
    }
  } finally {
    if (pending === controller) {
      pending = null;
      updateControls();
      if (request.method !== 'mock') void refreshNotes();
    }
  }
}

function clearFilmAudio(): void {
  audioJob?.abort();
  audioJob = undefined;
  filmAudio = audioBinding = undefined;
  audioHash = '';
  notebookRevision++;
  if (audioExport.hasAttribute('href')) URL.revokeObjectURL(audioExport.href);
  audioExport.removeAttribute('href');
  audioExport.hidden = true;
  audioButton.hidden = !supportsNotes(localFilm);
  uiText(audioButton, '转写原声');
  el('audio-status').textContent = '';
}
function showSource(title: string): void {
  clearFilmAudio();
  captionData = {version:'picture-v1', cues:[]};
  el('audio-engine-choice').hidden = !supportsNotes(localFilm);
  audioEngine.value = 'whisper';
  if (localFilm && supportsNotes(localFilm)) {
    let selected: string | null = null;
    try { selected = localStorage.getItem(playbackKey + '.engine.' + localFilm.selection); } catch { /* Optional preference. */ }
    if (localFilm.biliKey) selected = new URL(location.href).searchParams.get('asr') ?? selected;
    if (selected === 'deepseek') audioEngine.value = selected;
  }
  scanning?.abort();
  scanning = undefined;
  uiText(el('embedded-status'), '');
  uiText(embeddedButton, '读取内嵌字幕');
  embeddedButton.hidden = !supportsNotes(localFilm);
  visionStarted = false;
  notebook?.stop();
  notebook = undefined;
  castView = undefined;
  notebookRevision++;
  profileStatus = '';
  notebookInitError = '';
  el('view-toggle').hidden = true;
  loadingCaptions = false;
  const canSample = supportsNotes(localFilm);
  const visionOption = el<HTMLOptionElement>('vision-method');
  visionOption.disabled = visionOption.hidden = !canSample;
  if (!canSample && method() === 'V') methodSelect.value = serviceStatus?.api_key_configured ? 'B' : 'mock';
  const trial = !!localFilm?.visionTrial;
  prepareButton.hidden = el('load-subs').hidden = el('import-clips').hidden = trial;
  methodSelect.closest('label')!.hidden = trial;
  subtitleRevision++;
  clearSubtitleTrack();
  el('sub-sync').hidden = true;
  lastPlayingTime = null;
  invalidateTimeline(true);
  notice();
  input.value = '';
  const local = source.kind === 'local';
  if (local) el('film-title').textContent = title;
  else uiText(el('film-title'), title);
  uiText(el('source-label'), localFilm?.biliKey ? '哔哩哔哩' : local ? '本地视频' : '原创示例短片');
  el('local-tools').hidden = !local;
  el('checkpoints').hidden = el('suggestions').hidden = local;
  el('video-error').hidden = true;
  uiText(el('welcome-text'), local
    ? '加载字幕或导入片段资料，就可以聊已经看过的内容了。'
    : '看到想聊的地方就问我，我会跟着你的进度。');
  uiText(el('source-help'), local ? '这部视频还没有关联字幕或片段资料' : '');
}
function beginFileOpen(): number {
  downloadJob?.abort();
  downloadJob = undefined;
  window.clearTimeout(downloadDismiss);
  downloadFeedback.hidden = true;
  return ++fileRevision;
}
function loadDemo(): void {
  if (!demo) return;
  beginFileOpen();
  if (localFilm) { rememberPlayback(); clearFilmLink(); }
  localFilm = null;
  resumeTime = 0;
  source = { video_id: demo.video_id, source_version: demo.source_version, kind: 'demo' };
  showSource(demo.title);
  video.poster = new URL('./demo-cover.webp', import.meta.url).href;
  player.load(demo.media_url);
}
function clearFilmLink(): void {
  const url = new URL(location.href);
  url.searchParams.delete('watch');
  url.searchParams.delete('bili');
  url.searchParams.delete('asr');
  history.replaceState(null, '', url);
}
function rememberFilm(): void {
  try {
    // Keep the selected File in this history entry. A blob URL dies on reload.
    history.replaceState({ localFilm }, '');
  } catch {
    clearFilmLink();
    notice('浏览器无法保留这个文件，刷新后需要重新打开。');
  }
}
function rememberMaterials(): void {
  if (!localFilm || !supportsNotes(localFilm)) return;
  const { selection, binding, subtitle, subtitleOffset, subtitleBinding, subtitleKind, embeddedEmpty, viewing } = localFilm;
  void saveMaterials(selection, { binding, subtitle, subtitleOffset, subtitleBinding, subtitleKind, embeddedEmpty, viewing }).catch(() => {
    if (localFilm?.selection === selection) notice('浏览器未能保存这部影片的资料关联，切集后可能需要重新加载。');
  });
}
function rememberPlayback(): void {
  if (!localFilm || !player.ready || resumeTime > 0) return;
  try {
    const position = { time: player.time, method: method(), playbackNotes: true };
    if (supportsNotes(localFilm)) localStorage.setItem(playbackKey + '.' + localFilm.selection, JSON.stringify(position));
    sessionStorage.setItem(playbackKey, JSON.stringify({
      selection: localFilm.selection, ...position,
      speak: el<HTMLInputElement>('auto-speak').checked, comment: autoComment.checked,
      voice: el<HTMLSelectElement>('voice').value,
    }));
  } catch { /* The file and its question data are still in the history entry. */ }
}
function restorePlayback(selection: string, historySelection?: string, fileMode?: Method): void {
  resumeTime = 0;
  if (fileMode) methodSelect.value = fileMode;
  try {
    const session = JSON.parse(sessionStorage.getItem(playbackKey) ?? 'null');
    const sameTab = historySelection !== undefined && session?.selection === historySelection;
    const saved = sameTab ? session : JSON.parse(localStorage.getItem(playbackKey + '.' + selection) ?? 'null');
    if (!saved) return;
    if (Number.isFinite(saved.time)) resumeTime = Math.max(0, saved.time);
    if ((!fileMode || saved.playbackNotes || saved.method === 'C') && ['mock', 'B', 'C', 'V'].includes(saved.method))
      methodSelect.value = saved.method;
    if (sameTab) {
      if (typeof saved.speak === 'boolean') el<HTMLInputElement>('auto-speak').checked = saved.speak;
      if (typeof saved.comment === 'boolean') autoComment.checked = saved.comment;
      if (['stella', 'tide'].includes(saved.voice)) el<HTMLSelectElement>('voice').value = saved.voice;
    }
  } catch { /* Playback can start at the beginning when storage is unavailable. */ }
}
function showLinkedClips(): void {
  uiText(el('source-help'), '片段资料已关联');
  uiText(el('welcome-text'), '片段资料已就绪，看到想聊的地方就问我。');
}
function loadLocalFilm(film: LocalFilm): void {
  localFilm = film;
  source = { kind: 'local', ...(film.binding ?? { video_id: film.selection, source_version: '1' }) };
  showSource(film.title);
  if (film.binding) showLinkedClips();
  if (supportsNotes(film)) {
    if (!film.subtitle) configureNotebook(film, 'picture-v1', []);
    showNotebookMode();
  }
  if (film.visionTrial) {
    uiText(el('source-help'), '图文试播 · 小记随进度出现，重播复用');
    uiText(el('welcome-text'), '一起看吧，看到想聊的地方就叫我。');
  }
  video.removeAttribute('poster');
  if (typeof film.media === 'string') player.load(film.media);
  else player.loadFile(film.media);
}
async function openFilmFile(file: File, entry?: LocalFilm): Promise<void> {
  const revision = beginFileOpen();
  const selection = 'local-' + await fileKey(file);
  let stored: FilmMaterials | undefined;
  let warning = '';
  try { stored = await readMaterials(selection); }
  catch { warning = '浏览器未能读取已保存的资料，本次可以手动加载字幕。'; }
  if (revision !== fileRevision) return;
  rememberPlayback();
  if (!entry) clearFilmLink();
  const materials = stored ?? entry;
  const defaultMode = materials?.binding && !materials.subtitleBinding ? 'B' : 'V';
  restorePlayback(selection, entry?.selection, defaultMode);
  loadLocalFilm({ ...entry, ...stored, selection, media: file, title: file.name });
  rememberFilm();
  if (!stored && (entry?.binding || entry?.subtitle)) rememberMaterials();
  if (warning) notice(warning);
}
function downloadMessage(message: string) {
  uiText(downloadLabel, message);
  uiText(downloadAmount, '');
  downloadBar.hidden = true;
  downloadFeedback.hidden = false;
}

async function openNetworkFilm(url: string, requestedEngine?: string | null): Promise<void> {
  const revision = beginFileOpen();
  const controller = new AbortController();
  downloadJob = controller;
  downloadMessage('正在查找视频…');
  try {
    const {video: info, cached} = await downloadBiliVideo(url, controller.signal, (received, total) => {
      if (revision !== fileRevision) return;
      if (downloadBar.hidden) uiText(downloadLabel, '正在下载视频');
      downloadBar.hidden = false;
      if (total && total > 0) {
        downloadBar.max = total;
        downloadBar.value = received;
        const percent = Math.min(100, Math.floor(received / total * 100));
        uiText(downloadAmount, `${downloadSize(received)} / ${downloadSize(total)} · ${percent}%`);
      } else {
        downloadBar.removeAttribute('value');
        uiText(downloadAmount, format('已下载 {0}', downloadSize(received)));
      }
    });
    if (revision !== fileRevision) return;
    const selection = 'local-' + await digest(JSON.stringify([info.key, info.cid, info.sha256]));
    const materials = await readMaterials(selection).catch(() => undefined);
    if (revision !== fileRevision) return;
    rememberPlayback();
    clearFilmLink();
    const link = new URL(location.href);
    const [bv, page] = info.key.split('-p');
    if (requestedEngine === 'deepseek') link.searchParams.set('asr', requestedEngine);
    link.searchParams.set('bili', page === '1' ? bv : `https://www.bilibili.com/video/${bv}/?p=${page}`);
    history.replaceState(null, '', link);
    restorePlayback(selection, undefined, materials?.binding && !materials.subtitleBinding ? 'B' : 'V');
    loadLocalFilm({...materials, media:info.media_url, title:info.title, selection, biliKey:info.key, tags:info.tags});
    rememberFilm();
    downloadMessage(cached === undefined ? '视频已就绪' : cached ? '已使用本机缓存' : '视频下载完成');
    downloadDismiss = window.setTimeout(() => { downloadFeedback.hidden = true; }, 5000);
    networkForm.hidePopover();
  } catch (error) {
    if (revision !== fileRevision) return;
    const message = error instanceof Error ? error.message : '网络视频导入失败。';
    if (!source.video_id && demo) loadDemo();
    downloadMessage(message);
  } finally {
    if (downloadJob === controller) downloadJob = undefined;
  }
}
networkForm.addEventListener('submit', event => {
  event.preventDefault();
  void openNetworkFilm(networkUrl.value.trim());
});
el('bili-example').addEventListener('click', () => {
  networkUrl.value = 'https://www.bilibili.com/video/BV1RVsz6PExX/';
  void openNetworkFilm(networkUrl.value);
});

function autoScanShortFilm(film: LocalFilm) {
  return player.duration > 0 && player.duration <= 180 && (!(film.media instanceof File) || film.media.size <= 96 * 1024 ** 2);
}

function shouldReadFilmAudio(film: LocalFilm) {
  if (autoScanShortFilm(film)) return true;
  try { return localStorage.getItem(playbackKey + '.asr.' + film.selection) === '1'; }
  catch { return false; }
}

async function readFilmAudio() {
  const film = localFilm;
  if (!film || !supportsNotes(film) || !player.ready) return;
  if (audioJob) { audioJob.abort(); return; }
  const status = el('audio-status');
  const controller = new AbortController();
  audioJob = controller;
  notebook?.stop();
  uiText(audioButton, '取消转写');
  const cloud = audioEngine.value === 'deepseek';
  uiText(status, cloud ? '正在用 DeepSeek 官方 ASR 分段转写原声…' : '正在本机转写影片原声…');
  updateControls();
  try {
    const endpoint = film.biliKey ? `/api/bilibili/${film.biliKey}/transcript` : '/api/media/transcript';
    const audio = await requestJSON<FilmAudio>(endpoint + '?engine=' + audioEngine.value, {method:'POST', signal:controller.signal,
      body:film.media instanceof File ? film.media : undefined});
    controller.signal.throwIfAborted();
    // Containers and the browser can round the final audio sample differently.
    audio.cues = audio.cues.map(c => ({...c, end:Math.min(c.end, player.duration)})).filter(c => c.end > c.start);
    const hash = await digest(JSON.stringify(audio));
    controller.signal.throwIfAborted();
    filmAudio = audio;
    audioHash = hash;
    invalidateTimeline(true);
    await configureNotebook(film, captionData.version, captionData.cues);
    controller.signal.throwIfAborted();
    if (audio.cues.length) {
      const languageName = (locale: string) => new Intl.DisplayNames([locale], {type:'language'}).of(audio.language!) ?? audio.language!;
      const lang = audio.language ? {zh: languageName('zh-CN'), en: languageName('en')} : label('原语');
      uiText(status, cloud ? format('DeepSeek · {0} 段有文字 · 时间为音频分段范围', audio.cues.length) :
        format('Whisper 原声转写 · {0} · {1} 条', lang, audio.cues.length));
      audioExport.href = URL.createObjectURL(new Blob([webVtt(audio.cues)], {type:'text/vtt'}));
      audioExport.download = film.title + (cloud ? '.deepseek.vtt' : '.asr.' + (audio.language || 'und') + '.vtt');
      audioExport.hidden = false;
    } else {
      uiText(status, audio.state === 'no_audio' ? '视频没有音轨' : '原声中未识别到可用对白');
    }
    audioButton.hidden = true;
    try { localStorage.setItem(playbackKey + '.asr.' + film.selection, '1'); } catch { /* Optional resume hint. */ }
    showNotebookMode();
  } catch (error) {
    if (audioJob === controller) uiText(status, controller.signal.aborted ? '已取消原声转写' :
      format('{0} 当前对白未经原声核对。', label(error instanceof Error ? error.message : '原声转写失败')));
  } finally {
    if (audioJob === controller) {
      audioJob = undefined;
      uiText(audioButton, '转写原声');
      updateControls();
      void refreshNotes();
    }
  }
}
audioButton.addEventListener('click', () => void readFilmAudio());
audioEngine.addEventListener('change', () => {
  const film = localFilm;
  if (!film || !supportsNotes(film)) return;
  try { localStorage.setItem(playbackKey + '.engine.' + film.selection, audioEngine.value); } catch { /* Optional preference. */ }
  if (film.biliKey) {
    const link = new URL(location.href);
    link.searchParams.set('asr', audioEngine.value);
    history.replaceState(history.state, '', link);
  }
  clearFilmAudio();
  invalidateTimeline(true);
  void configureNotebook(film, captionData.version, captionData.cues);
  showNotebookMode();
  if (player.ready) void readFilmAudio();
});

async function readEmbedded() {
  const film = localFilm;
  if (!film || !supportsNotes(film) || !player.ready) return;
  if (scanning) {
    scanning.abort();
    return;
  }
  const status = el('embedded-status');
  const controller = new AbortController();
  scanning = controller;
  uiText(embeddedButton, '取消识别');
  uiText(status, '正在本机读取字幕轨和画面文字…');
  try {
    const url = film.biliKey ? `/api/bilibili/${film.biliKey}/captions` : '/api/media/captions';
    const data = await requestJSON<{kind:'ocr'|'track'|'none'; vtt:string}>(url, {method:'POST',
      body:film.media instanceof File ? film.media : undefined, signal:controller.signal});
    if (controller.signal.aborted || localFilm !== film) return;
    if (data.kind === 'none') {
      localFilm = {...film, embeddedEmpty:true};
      rememberMaterials();
      rememberFilm();
      uiText(status, '未检出字幕，可继续图文陪看。');
      return;
    }
    uiText(status, '');
    const name = data.kind === 'ocr' ? '画面字幕（OCR）.vtt' : '内封字幕.vtt';
    await loadSubtitles(new File([data.vtt], name, {type:'text/vtt'}), 0, false, data.kind);
  } catch (error) {
    if (scanning === controller) uiText(status, controller.signal.aborted ? '已取消字幕识别' :
      error instanceof Error ? error.message : '读取内嵌字幕失败。');
  } finally {
    if (scanning === controller) {
      scanning = undefined;
      uiText(embeddedButton, '读取内嵌字幕');
      advanceNotebook();
    }
  }
}
embeddedButton.addEventListener('click', () => void readEmbedded());

async function restoreLocalFilm(): Promise<boolean> {
  const revision = fileRevision;
  let film: LocalFilm | undefined = history.state?.localFilm;
  const params = new URL(location.href).searchParams;
  const bili = params.get('bili');
  if (bili && (!film || (film.biliKey && !Array.isArray(film.tags)))) {
    await openNetworkFilm(bili, params.get('asr'));
    return true;
  }
  const watch = params.get('watch');
  if (watch && !film) {
    if (!/^[a-zA-Z0-9_-]+$/.test(watch)) throw new Error('试片链接无效。');
    const base = `/screenings/${watch}`;
    const { title, video_id, source_version, vision_trial } = await requestJSON<FilmBinding & { title: string; vision_trial?:boolean }>(`${base}/source.json`);
    if (revision !== fileRevision || source.video_id) return true;
    autoComment.checked = false;
    film = { media: `${base}/video.mp4`, title, selection: base, binding: { video_id, source_version }, visionTrial:vision_trial };
  }
  if (!film?.selection || !(film.media instanceof File || typeof film.media === 'string')) return false;
  if (film.media instanceof File) await openFilmFile(film.media, film);
  else {
    restorePlayback(film.selection, film.selection, film.biliKey ? 'V' : undefined);
    loadLocalFilm(film);
  }
  return true;
}
video.addEventListener('loadedmetadata', () => {
  if (localFilm && supportsNotes(localFilm) && !audioJob && !filmAudio &&
      shouldReadFilmAudio(localFilm)) void readFilmAudio();
  if (localFilm?.visionTrial && !subtitleTrack) {
    subtitleTrack = document.createElement('track');
    subtitleTrack.kind = 'subtitles'; subtitleTrack.label = '简体中文'; subtitleTrack.srclang = 'zh';
    subtitleTrack.src = localFilm.selection + '/captions.vtt';
    video.append(subtitleTrack);
    subtitleTrack.track.mode = 'showing';
  }
  if (localFilm?.subtitle && !subtitleTrack) {
    void loadSubtitles(localFilm.subtitle, localFilm.subtitleOffset ?? 0, true, localFilm.subtitleKind);
  } else if (localFilm && supportsNotes(localFilm) && !localFilm.subtitle && !scanning) {
    if (localFilm.embeddedEmpty) uiText(el('embedded-status'), '未检出画面字幕');
    else if (!localFilm.binding && autoScanShortFilm(localFilm)) void readEmbedded();
  }
  if (resumeTime > 0) player.seek(resumeTime);
  resumeTime = 0;
});
video.addEventListener('seeking', () => {
  notebook?.seek(player.time);
  lastPlayingTime = null;
  video.removeAttribute('poster');
  const before = transcript.childElementCount;
  invalidateTimeline();
  notice(before > transcript.childElementCount ? '已回到较早的剧情，后续对话已移除。' : '');
  updateTime();
});
video.addEventListener('play', () => { lastPlayingTime = player.time; voice.cancel(); });
video.addEventListener('play', async () => {
  const film = localFilm;
  if (!film?.visionTrial || visionStarted) return;
  visionStarted = true;
  try {
    await requestJSON(`/api/screenings/${source.video_id}/start`, {method:'POST'});
    if (localFilm === film) void refreshNotes();
  } catch (error) {
    if (localFilm === film) {
      visionStarted = false;
      notice(error instanceof Error ? error.message : '后台预看未能启动。');
    }
  }
});
video.addEventListener('seeked', () => { lastPlayingTime = video.paused ? null : player.time; });
video.addEventListener('timeupdate', () => void onCommentTime());
video.addEventListener('pause', () => { notebook?.stop(); lastPlayingTime = null; cancelComment(); });
video.addEventListener('ended', cancelComment);
autoComment.addEventListener('change', () => { if (!autoComment.checked) cancelComment(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  cancelComment();
  if (voice.state === 'permission' || voice.state === 'recording') voice.cancel();
});
for (const event of ['seeked', 'timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'durationchange']) {
  video.addEventListener(event, updateTime);
}
video.addEventListener('error', () => {
  invalidateTimeline();
  el('video-error').hidden = false;
  uiText(el('video-error'), source.kind === 'local'
    ? '浏览器无法播放这个文件。请尝试 H.264 编码的 MP4，或换一个文件。'
    : '示例短片未能加载，请检查本地服务与 data/demo/demo.mp4。');
  updateTime();
});
el('choose-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) {
    player.pause();
    void openFilmFile(file);
  }
  fileInput.value = '';
});
el('load-demo').addEventListener('click', loadDemo);
modeChoice.addEventListener('change', () => {
  el('view-episode').hidden = (modeChoice.value === 'auto' ? castView?.automatic : modeChoice.value) === 'fan';
});
el('view-options').addEventListener('beforetoggle', event => {
  if ((event as ToggleEvent).newState === 'open') showCastSettings();
});
el('view-options').addEventListener('submit', event => {
  event.preventDefault();
  if (!localFilm || !castView) return;
  const pref: ViewingPreference = {mode:modeChoice.value as ViewingPreference['mode']};
  const series = el<HTMLInputElement>('view-series').value.trim();
  const episode = el<HTMLInputElement>('view-number').valueAsNumber;
  if (!el('view-episode').hidden && (series || episode)) {
    if (!series || !episode) { notice('跨集记忆需要作品名和集数。'); return; }
    Object.assign(pref, {series, episode, season:el<HTMLInputElement>('view-season').valueAsNumber || 1});
  } else if (el('view-episode').hidden && localFilm.viewing?.series) Object.assign(pref, {series:localFilm.viewing.series,
    episode:localFilm.viewing.episode, season:localFilm.viewing.season});
  player.pause();
  invalidateTimeline(true);
  notebook = undefined;
  castView = undefined;
  localFilm = {...localFilm, viewing:pref};
  rememberFilm(); rememberMaterials();
  el('view-options').hidePopover();
  void configureNotebook(localFilm, captionData.version, captionData.cues);
});
for (const button of checkpoints) button.addEventListener('click', () => seek(Number(button.dataset.seek)));
for (const button of suggestions) button.addEventListener('click', () => void submitQuestion(button.dataset.question ?? ''));
el('question-form').addEventListener('submit', event => {
  event.preventDefault();
  if (send.disabled) return;
  if (voice.state === 'recording') voice.finishRecording('send');
  else void submitQuestion(input.value.trim());
});
input.addEventListener('input', updateControls);
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && voice.state !== 'recording') {
    event.preventDefault();
    void submitQuestion(input.value.trim());
  }
});

function applyServiceStatus(status: ServiceStatus) {
  const becameConfigured = !serviceStatus?.api_key_configured && status.api_key_configured;
  serviceStatus = status;
  if (becameConfigured && method() === 'mock') {
    methodSelect.value = 'B';
    invalidateTimeline();
  }
  document.body.classList.toggle('speech-ready', status.api_key_configured);
}

el('configure-key').addEventListener('click', apiKey.open);
async function connect(): Promise<void> {
  try {
    const [status, demoInfo] = await Promise.all([
      requestJSON<ServiceStatus>('/api/status'), demo ?? requestJSON<Demo>('/api/demo'), refreshRoles(),
    ]);
    demo = demoInfo;
    applyServiceStatus(status);
    apiKey.update(status);
    uiText(el('connection'), '本地服务已连接');
    notice();
    if (!source.video_id && !fileRevision) {
      try {
        if (!await restoreLocalFilm() && !fileRevision) loadDemo();
      } catch {
        uiText(el('film-title'), '试片未能载入');
        notice('无法读取这段本机试片。可以重新打开视频，或在设置中刷新连接。');
      }
    } else void refreshNotes();
  } catch {
    serviceStatus = null;
    document.body.classList.remove('speech-ready');
    uiText(el('connection'), '本地服务未连接');
    apiKey.update(null);
    notice('未连接到本地服务。启动后端后，在设置中点“刷新连接”。');
  }
  renderVoice();
}
el('refresh-status').addEventListener('click', () => void connect());
methodSelect.addEventListener('change', () => {
  if (localFilm && supportsNotes(localFilm) && method() !== 'V') {
    if (localFilm.binding) showLinkedClips();
    else uiText(el('source-help'), '加载字幕或导入片段资料');
  }
  showNotebookMode();
  invalidateTimeline(true);
  notice();
  void refreshNotes();
});
async function prepareClips(): Promise<void> {
  settings.hidePopover();
  player.pause();
  voice.cancel();
  const controller = new AbortController();
  preparing = controller;
  const selected = method();
  const memoryType = label(memoryLabel(selected));
  notice(format('正在为当前完整片段生成{0}…', memoryType));
  void refreshNotes();
  updateControls();
  try {
    const result = await requestJSON<{ created: number; remaining: number }>(selected === 'C' ? '/api/events/prepare' : '/api/summaries/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ video_id: noteSource().video_id, source_version: noteSource().source_version, cutoff_seconds: player.time }),
    });
    if (!controller.signal.aborted) notice(result.remaining ? format('已生成 {0} 段，还剩 {1} 段。', result.created, result.remaining) : format('{0}已准备好，本次处理 {1} 段。', memoryType, result.created));
  } catch (error) {
    if (!controller.signal.aborted) notice(error instanceof Error ? error.message : format('{0}准备失败。', memoryType));
  } finally {
    if (preparing === controller) {
      preparing = null;
      updateControls();
      void refreshNotes();
    }
  }
}
prepareButton.addEventListener('click', prepareClips);
prepareMore.addEventListener('click', prepareClips);
const clipsInput = el<HTMLInputElement>('clips-input');
el('import-clips').addEventListener('click', () => clipsInput.click());
clipsInput.addEventListener('change', async () => {
  const file = clipsInput.files?.[0];
  clipsInput.value = '';
  if (!file || source.kind !== 'local') return;
  const original = source;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('资料文件最大为 2 MiB。');
    const packet = JSON.parse(await file.text());
    if (source !== original) return;
    if (typeof packet.duration_seconds !== 'number' || Math.abs(packet.duration_seconds - player.duration) > 1) throw new Error('资料中的时长与当前视频不符。');
    const imported = await requestJSON<{ video_id: string; source_version: string }>('/api/clips/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(packet),
    });
    if (source !== original) return;
    if (!localFilm) return;
    const binding = { video_id: imported.video_id, source_version: imported.source_version };
    scanning?.abort();
    scanning = undefined;
    uiText(embeddedButton, '读取内嵌字幕');
    uiText(el('embedded-status'), '');
    subtitleRevision++;
    localFilm = { ...localFilm, binding, subtitleBinding: false };
    source = { kind: 'local', ...binding };
    if (['mock', 'V'].includes(method())) methodSelect.value = 'B';
    loadingCaptions = false;
    showNotebookMode();
    invalidateTimeline(true);
    showLinkedClips();
    notice('已关联片段资料，可直接提问。');
    rememberFilm();
    rememberMaterials();
    void refreshNotes();
  } catch (error) {
    if (source === original) notice(error instanceof Error ? error.message : '资料导入失败。');
  }
});

function clearSubtitleTrack(): void {
  exportCaptions.hidden = true;
  exportCaptions.removeAttribute('href');
  if (!subtitleTrack) return;
  subtitleTrack.remove();
  URL.revokeObjectURL(subtitleTrack.src);
  subtitleTrack = null;
}
async function bindSubtitles(film: LocalFilm, cues: Subtitle[], duration: number, audioLabel = '', captions: Subtitle[] = []) {
  const clips = audioLabel ? dialogueClips(cues, audioLabel, captions, duration) :
    subtitleClips(cues, duration).map(c => ({...c, visual_description: '参考字幕 · ' + c.transcript, transcript: ''}));
  const media = film.media;
  const identity = typeof media === 'string' ? await digest(JSON.stringify(media)) : await fileKey(media);
  const packet = { video_id: (audioLabel ? 'asr-' : 'subs-') + identity, title: film.title.slice(0, 200),
    duration_seconds: duration, source_version: await digest(JSON.stringify([duration, clips])), clips };
  const imported = await requestJSON<FilmBinding>('/api/clips/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(packet),
  });
  return { video_id: imported.video_id, source_version: imported.source_version };
}
async function loadSubtitles(file: File, offset: number, restoring = false, kind?: 'ocr' | 'track'): Promise<void> {
  const film = localFilm;
  if (!film || !player.ready) return;
  const revision = ++subtitleRevision;
  const duration = player.duration;
  loadingCaptions = true;
  notebook?.stop();
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('字幕文件最大为 2 MiB。');
    const bytes = await file.arrayBuffer();
    const cues = matchVideo(parseSubtitles(decodeSubtitles(bytes), file.name), duration, offset);
    if (revision !== subtitleRevision) return;
    const captionVersion = await digest(JSON.stringify(cues));
    if (revision !== subtitleRevision) return;
    let binding = film.binding;
    let subtitleBinding = film.subtitleBinding;
    let warning = '';
    if (!binding || (subtitleBinding && !restoring)) {
      try {
        binding = await bindSubtitles(film, cues, duration);
        subtitleBinding = true;
      } catch (error) {
        binding = undefined;
        subtitleBinding = false;
        warning = error instanceof Error ? error.message : '问答资料导入失败。';
      }
    }
    if (revision !== subtitleRevision) return;
    clearSubtitleTrack();
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = file.name;
    track.default = kind !== 'ocr';
    track.src = URL.createObjectURL(new Blob([webVtt(cues)], { type: 'text/vtt' }));
    video.append(track);
    for (const native of Array.from(video.textTracks)) {
      if (native !== track.track && ['subtitles', 'captions'].includes(native.kind)) native.mode = 'disabled';
    }
    track.track.mode = kind === 'ocr' ? 'hidden' : 'showing';
    subtitleTrack = track;
    if (kind) {
      exportCaptions.href = track.src;
      exportCaptions.download = film.title + '.vtt';
      exportCaptions.hidden = false;
    }
    const subtitle = restoring ? file : new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
    localFilm = { ...localFilm!, subtitle, subtitleOffset: offset, binding, subtitleBinding, subtitleKind: kind, embeddedEmpty: false };
    uiText(el('embedded-status'), kind === 'ocr' ? format('画面字幕 · OCR 识别 {0} 条', cues.length) :
      kind === 'track' ? format('内封字幕轨 · {0} 条', cues.length) : '');
    embeddedButton.hidden = true;
    if (supportsNotes(film)) {
      await configureNotebook(film, captionVersion, cues);
      if (revision !== subtitleRevision) return;
    }
    const next = binding ?? { video_id: film.selection, source_version: '1' };
    if (source.video_id !== next.video_id || source.source_version !== next.source_version) {
      source = { kind: 'local', ...next };
      if (binding && method() === 'mock') methodSelect.value = 'B';
      invalidateTimeline(true);
    }
    el('sub-sync').hidden = false;
    subtitleOffset.value = String(offset);
    uiText(el('source-help'), format('{0}{1}', file.name, label(warning ? ' · 仅显示字幕' : subtitleBinding ? ' · 字幕已关联问答' : ' · 问答使用片段资料')));
    if (binding) uiText(el('welcome-text'), '看到想聊的地方就问我。');
    showNotebookMode();
    notice(warning ? format('字幕已加载，问答资料未关联。{0}', label(warning)) : '');
    rememberFilm();
    if (!restoring || !film.binding) rememberMaterials();
    void refreshNotes();
  } catch (error) {
    if (revision !== subtitleRevision) return;
    subtitleOffset.value = String(film.subtitleOffset ?? 0);
    notice(error instanceof Error ? error.message : '字幕加载失败。');
    if (!notebook && supportsNotes(film)) configureNotebook(film, 'picture-v1', []);
  } finally {
    if (revision === subtitleRevision) {
      loadingCaptions = false;
      updateControls();
      advanceNotebook();
    }
  }
}
const subsInput = el<HTMLInputElement>('subs-input');
el('load-subs').addEventListener('click', () => subsInput.click());
subsInput.addEventListener('change', () => {
  const file = subsInput.files?.[0];
  subsInput.value = '';
  if (file) {
    scanning?.abort();
    scanning = undefined;
    uiText(embeddedButton, '读取内嵌字幕');
    uiText(el('embedded-status'), '');
    void loadSubtitles(file, 0);
  }
});
subtitleOffset.addEventListener('change', () => {
  if (localFilm?.subtitle) void loadSubtitles(localFilm.subtitle, subtitleOffset.valueAsNumber, false, localFilm.subtitleKind);
});

recordButton.addEventListener('click', () => {
  if (voice.state === 'permission' || recordButton.disabled) return;
  if (voice.state === 'recording') {
    voice.finishRecording();
    return;
  }
  player.pause();
  notice();
  void voice.start((text, endedAt, action) => {
    const words = text.trim();
    if (!words) { notice('没有识别到语音，可以再试一次。'); return; }
    // Keep existing text and any edits made while dictation was being transcribed.
    const space = /[a-z0-9]$/i.test(input.value) && /^[a-z0-9]/i.test(words) ? ' ' : '';
    input.setRangeText(space + words, input.value.length, input.value.length, 'end');
    updateControls();
    if (input.value.trim().length > input.maxLength) {
      notice(format('识别结果已放入输入框，问题超过 {0} 字，请精简后再发送。', input.maxLength));
    } else if (action === 'send' && canAsk()) {
      void submitQuestion(input.value.trim(), endedAt);
      return;
    }
    input.focus({preventScroll: true});
  });
});
// A held Enter key can generate additional native button clicks.
recordButton.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
});
window.addEventListener('blur', () => {
  if (voice.state === 'recording') voice.cancel();
});
el('stop-voice').addEventListener('click', () => voice.cancel());
el('auto-speak').addEventListener('change', () => {
  if (!el<HTMLInputElement>('auto-speak').checked && (voice.state === 'speaking' || voice.state === 'synthesizing')) voice.cancel();
});
window.addEventListener('pagehide', event => {
  viewingCall.hangup();
  notebook?.stop();
  rememberPlayback();
  cancelComment();
  voice.cancel();
  if (!event.persisted) {
    scanning?.abort();
    audioJob?.abort();
    pending?.abort();
    preparing?.abort();
    notesRequest?.abort();
    player.destroy();
  }
});
void connect();
