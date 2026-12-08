import { responseError } from './api';

interface BiliFilm { key: string; title: string; media_url: string; cid: string; sha256: string; tags?: string[] }
type DownloadEvent =
  | { type: 'download'; received: number; total: number | null }
  | { type: 'ready'; video: BiliFilm; cached: boolean }
  | { type: 'error'; detail: string };

export async function downloadBiliVideo(url: string, signal: AbortSignal,
  onProgress: (received: number, total: number | null) => void) {
  const response = await fetch('/api/bilibili/open', {
    method: 'POST', signal, body: JSON.stringify({url}),
    headers: {'Content-Type': 'application/json', Accept: 'application/x-ndjson'},
  });
  if (!response.ok) throw await responseError(response);
  if (response.headers.get('content-type')?.startsWith('application/json')) {
    return {video: await response.json() as BiliFilm, cached: undefined};
  }
  if (!response.body) throw new Error('未收到视频下载结果，请重新打开链接。');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      const lines = (pending + value).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        const event: DownloadEvent = JSON.parse(line);
        if (event.type === 'error') throw new Error(event.detail);
        if (event.type === 'ready') return event;
        if (event.type === 'download') onProgress(event.received, event.total);
      }
    }
  } finally {
    reader.releaseLock();
  }
  throw new Error('下载连接中断，请重新打开链接。');
}

export function downloadSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}
