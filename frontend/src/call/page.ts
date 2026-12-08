import { format, setupLanguage, uiText } from '../i18n';
import './style.css';
import { requestJSON, type ServiceStatus } from '../api';
import { setupMicrophone } from '../microphone';
import { setupWhaleAvatar } from '../whale-avatar';
import { CallSession, ordinaryReply } from './session';
import { setupAutoInterrupt } from './interrupt-setting';
import { setupVoiceVolume } from '../volume';
import { setupApiKey } from '../api-key';

const apiKey = setupApiKey('/api/call/status', applyServiceStatus);
setupLanguage();

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const avatar = el('whale');
const dial = el<HTMLButtonElement>('dial');
const mute = el<HTMLButtonElement>('mute');
const interrupt = el<HTMLButtonElement>('interrupt');
const microphone = el<HTMLSelectElement>('microphone');
const voice = el<HTMLSelectElement>('voice');
const log = el('log');
const hint = el('hint');
let connectedAt = 0;
let lastReply: HTMLElement | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let checking = false;

function notice(text: string) {
  const note = el('notice');
  uiText(note, text);
  note.hidden = !text;
}
function clock() {
  const seconds = Math.floor((performance.now() - connectedAt) / 1000);
  el('timer').textContent = [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
}

const stateLabels = {idle:'等待拨打', connecting:'正在连接麦克风', listening:'正在听你说', recording:'你在说',
  transcribing:'正在识别语音', thinking:'大肥鱼在想', synthesizing:'正在准备语音', speaking:'大肥鱼在说'};
const session = new CallSession(setupMicrophone(microphone, el('call-settings')), ordinaryReply({name:'肥宅鱼', overrides:{}}),
  () => voice.value, {
    state(state) {
      const active = state !== 'idle';
      document.body.dataset.state = state;
      avatar.dataset.voiceState = state === 'listening' && session.muted ? 'idle' : state;
      avatar.dataset.speaking = String(state === 'speaking');
      if (state === 'listening' && !connectedAt) {
        connectedAt = performance.now();
        timer = setInterval(clock, 1000);
      }
      const didConnect = !!connectedAt;
      if (!active) {
        if (connectedAt) clock();
        clearInterval(timer);
        connectedAt = 0;
      }
      uiText(dial.querySelector('span')!, active ? '挂断' : '拨打电话');
      dial.classList.toggle('end', active);
      mute.hidden = interrupt.hidden = !active;
      mute.disabled = state === 'connecting';
      mute.setAttribute('aria-pressed', String(session.muted));
      uiText(mute.querySelector('span')!, session.muted ? '取消静音' : '静音');
      interrupt.disabled = !['transcribing','thinking','synthesizing','speaking'].includes(state);
      microphone.disabled = active;
      uiText(el('device'), session.device ? format('通话设备 · {0}', session.device) : '');
      uiText(el('state'), state === 'listening' && session.muted ? '麦克风已静音'
        : state === 'idle' && didConnect ? '通话已结束' : stateLabels[state]);
    },
    emotion(value) { avatar.dataset.emotion = value; },
    message(who, text) {
      hint.hidden = true;
      const row = document.createElement('div');
      row.className = who;
      const label = document.createElement('b');
      uiText(label, who === 'user' ? '你' : '大肥鱼');
      const message = document.createElement('p');
      message.textContent = text;
      row.append(label, message);
      log.append(row);
      log.scrollTop = log.scrollHeight;
      if (who === 'assistant') lastReply = label;
    },
    interrupted() { if (lastReply) uiText(lastReply, '大肥鱼 · 未播完'); },
    notice,
  });
const autoInterrupt = setupAutoInterrupt(el<HTMLInputElement>('auto-interrupt'), value => session.setAutoInterrupt(value));
setupVoiceVolume(level => session.setVolume(level));
session.setAutoInterrupt(autoInterrupt.checked);

try { if (localStorage.getItem('call.voice') === 'tide') voice.value = 'tide'; } catch { /* Private browsing. */ }
voice.addEventListener('change', () => {
  try { localStorage.setItem('call.voice', voice.value); } catch { /* Session-only selection. */ }
});
mute.addEventListener('click', () => session.toggleMute());
interrupt.addEventListener('click', () => session.interrupt());
dial.addEventListener('click', () => {
  if (session.state !== 'idle') { session.hangup(); return; }
  if (checking) return;
  if (needsKey) { apiKey.open(); return; }
  if (!ready) { void checkService(); return; }
  log.replaceChildren();
  hint.hidden = false;
  lastReply = undefined;
  el('timer').textContent = '00:00';
  void session.connect();
});
window.addEventListener('pagehide', () => session.hangup());

let ready = false;
let needsKey = false;
function applyServiceStatus(status: ServiceStatus) {
  needsKey = !status.api_key_configured;
  ready = !needsKey && status.ffmpeg_available;
  if (session.state !== 'idle') return;
  uiText(dial.querySelector('span')!, needsKey ? '配置 DeepSeek' : ready ? '拨打电话' : '重新连接');
  uiText(el('state'), needsKey ? '等待配置 API Key' : ready ? '等待拨打' : '通话服务未就绪');
  notice(needsKey ? '语音功能需要 API Key。' : ready ? '' : '语音服务缺少 FFmpeg，安装后请重新连接。');
}
async function checkService() {
  checking = dial.disabled = true;
  try {
    const status = await requestJSON<ServiceStatus>('/api/call/status', {cache:'no-store'});
    apiKey.update(status);
    applyServiceStatus(status);
  } catch (error) {
    ready = needsKey = false;
    apiKey.update(null);
    notice(error instanceof Error && !error.message.includes('404') ? error.message : '当前服务尚未加载通话接口，请重启更新后的服务。');
    uiText(el('state'), '通话服务未就绪');
    uiText(dial.querySelector('span')!, '重新连接');
  } finally {
    checking = dial.disabled = false;
  }
}
void checkService();
setupWhaleAvatar(avatar, () => session.mouthOpening());
