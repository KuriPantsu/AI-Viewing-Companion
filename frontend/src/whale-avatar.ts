import { uiText } from './i18n';
import './whale-avatar.css';

type Version = 'v1' | 'v2';
const preference = 'viewing-whale-model';

// A host-only cookie lets the player and call launcher ports share the model.
function savedVersion(): Version | undefined {
  try {
    const cookie = document.cookie.split('; ').find(entry => entry.startsWith(preference+'='));
    const value = cookie?.slice(preference.length+1);
    return value === 'v1' || value === 'v2' ? value : undefined;
  } catch { return undefined; }
}

function companionPose(stage: HTMLElement) {
  if (stage.dataset.petReaction) return 'petted';
  switch (stage.dataset.voiceState) {
    case 'recording': case 'listening': return 'listening';
    case 'transcribing': case 'thinking': return 'thinking';
    case 'synthesizing': return 'ready';
    default: return stage.dataset.emotion || 'idle';
  }
}

export function setupWhaleAvatar(stage: HTMLElement, mouth: () => number) {
  const button = document.querySelector<HTMLButtonElement>('#choose-live2d')!;
  const picker = document.querySelector<HTMLDialogElement>('#live2d-picker')!;
  const options = picker.querySelectorAll<HTMLButtonElement>('button[data-version]');
  const canvas = stage.querySelector('canvas')!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let version = savedVersion() ?? 'v2';
  let loading: AbortController | undefined;

  async function renderChoice() {
    if (loading || stage.dataset.role !== '肥宅鱼') return;
    delete stage.dataset.modelFallback;
    const task = loading = new AbortController();
    const signal = task.signal;
    const selected = version;
    try {
      if (selected === 'v2') {
        const {mountWhaleV2} = await import('./whale-v2');
        signal.throwIfAborted();
        await mountWhaleV2(stage, {
          mouth, tail: () => !reduced.matches, idle: () => !reduced.matches,
          pose: () => companionPose(stage), onPose: name => { stage.dataset.pose = name; },
        }, signal);
      } else {
        const {mountWhale} = await import('./whale');
        signal.throwIfAborted();
        await mountWhale(stage, mouth, signal);
      }
    } catch {
      if (signal.aborted) return;
      task.abort();
      loading = undefined;
      stage.dataset.modelFallback = 'true';
    }
  }

  function reset() {
    loading?.abort();
    loading = undefined;
    delete stage.dataset.rendered;
    delete stage.dataset.pose;
    delete stage.dataset.modelFallback;
  }
  function refresh() {
    const active = stage.dataset.role === '肥宅鱼';
    button.hidden = !active;
    if (!active && picker.open) picker.close();
    if (stage.dataset.modelVersion !== version) {
      reset();
      stage.dataset.modelVersion = version;
      canvas.width = version === 'v2' ? 627 : 588;
      canvas.height = version === 'v2' ? 627 : 668;
    }
    for (const option of options) option.setAttribute('aria-pressed', String(option.dataset.version === version));
    if (active) void renderChoice(); else reset();
  }
  function syncPreference() {
    const saved = savedVersion();
    if (saved && saved !== version) { version = saved; refresh(); }
  }
  button.addEventListener('click', () => {
    syncPreference();
    const status = picker.querySelector<HTMLElement>('[role="status"]')!;
    uiText(status, stage.dataset.modelFallback ? '动画加载失败，点选角色可重试。' : '');
    picker.showModal();
    picker.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  });
  for (const option of options) option.addEventListener('click', () => {
    version = option.dataset.version as Version;
    try { document.cookie = preference+'='+version+'; Path=/; Max-Age=31536000; SameSite=Lax'; }
    catch { /* The choice still applies to this page when cookies are blocked. */ }
    picker.close();
    refresh();
  });
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); reset(); stage.dataset.modelFallback = 'true'; });
  canvas.addEventListener('webglcontextrestored', () => { reset(); refresh(); });
  window.addEventListener('focus', syncPreference);
  window.addEventListener('pageshow', syncPreference);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncPreference(); });
  if ('cookieStore' in window) (window.cookieStore as EventTarget).addEventListener('change', syncPreference);
  refresh();
  return refresh;
}
