export interface Subtitle { start: number; end: number; text: string }

export function decodeSubtitles(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030').decode(bytes); }
}

function seconds(time: string): number {
  if (!/^(?:\d+:)?\d{1,2}:[0-5]\d[.,]\d{1,3}$/.test(time)) return NaN;
  return time.replace(',', '.').split(':').reduce((value, part) => value * 60 + Number(part), 0);
}

function assText(source: string): string {
  let drawing = false;
  return source.split(/(\{[^}]*\})/).map(part => {
    if (!part.startsWith('{')) return drawing ? '' : part;
    for (const match of part.matchAll(/\\p(\d+)/gi)) drawing = Number(match[1]) > 0;
    return '';
  }).join('').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ');
}

export function parseSubtitles(content: string, filename: string): Subtitle[] {
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues: Subtitle[] = [];
  function add(start: string, end: string, raw: string) {
    const cue = { start: seconds(start.trim()), end: seconds(end.trim()), text: raw.trim() };
    if (cue.start >= 0 && cue.end > cue.start && cue.text) cues.push(cue);
  }
  if (/\.(ass|ssa)$/i.test(filename)) {
    let inEvents = false;
    let format = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    for (const line of lines.split('\n').map(line => line.trim())) {
      if (line.startsWith('[')) inEvents = /^\[Events\]$/i.test(line);
      if (!inEvents) continue;
      if (/^Format:/i.test(line)) format = line.slice(7).toLowerCase().split(',').map(x => x.trim());
      if (!/^Dialogue:/i.test(line) || format.at(-1) !== 'text') continue;
      const parts = line.slice(9).split(',');
      const start = parts[format.indexOf('start')], end = parts[format.indexOf('end')];
      if (start && end) add(start, end, assText(parts.slice(format.length - 1).join(',')));
    }
  } else if (/\.(srt|vtt)$/i.test(filename)) {
    for (const block of lines.split(/\n[ \t]*\n/)) {
      const [first, second, ...rest] = block.trim().split('\n');
      if (/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(first)) continue;
      const hasId = !first.includes('-->');
      const timing = (hasId ? second : first)?.match(/^(\S+)\s*-->\s*(\S+)/);
      if (!timing) continue;
      const plain = (hasId ? rest : [second, ...rest]).join('\n').replace(/<[^>\n]+>/g, '')
        .replace(/&(lt|gt|amp|nbsp);/g, (_, key: string) => ({ lt: '<', gt: '>', amp: '&', nbsp: ' ' })[key]!);
      add(timing[1], timing[2], plain);
    }
  }
  if (!cues.length) throw new Error('没有读到带时间的字幕，请选择 ASS、SSA、SRT 或 VTT 文件。');
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

export function matchVideo(cues: Subtitle[], duration: number, offset: number): Subtitle[] {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(offset)) throw new Error('请等待视频时长加载完成。');
  if (cues.some(cue => cue.end + offset > duration + 5)) throw new Error('字幕时间超过这段视频，请确认选择的是同一集或同一剪辑。');
  const aligned = cues.map(cue => ({ ...cue, start: Math.max(0, cue.start + offset), end: cue.end + offset }))
    .filter(cue => cue.start < duration && cue.end > cue.start);
  if (!aligned.length) throw new Error('字幕没有落在视频的播放时间内。');
  return aligned;
}

export function webVtt(cues: Subtitle[]): string {
  function time(s: number) { return new Date(Math.round(s * 1000)).toISOString().slice(11, 23); }
  return 'WEBVTT\n\n' + cues.map(cue => time(cue.start) + ' --> ' + time(cue.end) + '\n' +
    cue.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n\s*\n/g, '\n')).join('\n\n') + '\n';
}

// Group by when a line finishes, including for overlapping subtitle tracks.
export function subtitleClips(cues: Subtitle[], duration: number, emptyText = '本段无字幕资料。') {
  const width = Math.min(120, Math.max(8, Math.ceil(duration / 250)));
  const groups = new Map<number, Subtitle[]>();
  for (const cue of cues) {
    if (cue.end > duration) continue;
    const key = Math.ceil(cue.end / width);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(cue);
  }
  const clips: { clip_id: string; start_seconds: number; end_seconds: number; transcript: string }[] = [];
  let start = 0;
  function append(end: number, transcript: string) {
    if (clips.length === 300 || transcript.length > 8000) throw new Error('字幕超出问答资料容量，可选择较短的片段。');
    clips.push({ clip_id: 'sub-' + (clips.length + 1), start_seconds: start, end_seconds: end, transcript });
    start = end;
  }
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const group = groups.get(key)!;
    const end = group.reduce((max, cue) => Math.max(max, cue.end), 0);
    while (end - start > 120) append(Math.floor(start) + 120, emptyText);
    append(end, group.map(cue => cue.text).join('\n'));
  }
  if (!clips.length) throw new Error('视频时长内没有完整的字幕对白。');
  return clips;
}

export function dialogueClips(audio: Subtitle[], label: string, captions: Subtitle[], duration: number) {
  function labeled(cues: Subtitle[], source: string) {
    return cues.map(c => ({...c, text: `${source} ${c.start.toFixed(1)}–${c.end.toFixed(1)}s · ${c.text}`}));
  }
  const cues = [...labeled(audio, label), ...labeled(captions, '参考字幕')];
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return subtitleClips(cues, duration, '本段没有可用的对白文字。');
}
