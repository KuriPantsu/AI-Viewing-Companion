import './volume.css';

function read(key: string) {
  try { return localStorage.getItem('viewing-companion.' + key); } catch { return null; }
}

function remember(key: string, value: string) {
  try { localStorage.setItem('viewing-companion.' + key, value); } catch { /* Session only. */ }
}

function savedLevel(key: string, fallback: number) {
  const raw = read(key);
  const level = Number(raw);
  return raw?.trim() && Number.isFinite(level) && level >= 0 && level <= 1 ? level : fallback;
}

export function setupVideoVolume(video: HTMLVideoElement) {
  const key = 'video-volume';
  video.volume = savedLevel(key, video.volume);
  if (read('video-muted') === 'true') video.muted = true;
  const save = () => {
    remember(key, String(video.volume));
    remember('video-muted', String(video.muted));
  };
  video.addEventListener('volumechange', save);
  window.addEventListener('pagehide', save);
}

export function setupVoiceVolume(apply: (level: number) => void) {
  const key = 'voice-volume';
  const slider = document.getElementById(key) as HTMLInputElement;
  const value = document.getElementById('voice-volume-value')!;
  const setLevel = (level: number) => {
    const percent = Math.round(level * 100);
    slider.value = String(percent);
    value.textContent = percent + '%';
    slider.setAttribute('aria-valuetext', value.textContent);
    apply(level);
  };
  setLevel(savedLevel(key, 1));
  slider.addEventListener('input', () => {
    const level = slider.valueAsNumber / 100;
    setLevel(level);
    remember(key, String(level));
  });
}
