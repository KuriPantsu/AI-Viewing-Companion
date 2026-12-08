// Prepare the bounded ARIA pilot locally. Only raw frames, within-window text and timestamps reach the vision model.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodeSubtitles, parseSubtitles, webVtt } from '../frontend/src/subtitles.ts';

const [movie, subtitles] = process.argv.slice(2);
if (!movie || !subtitles) throw new Error('Pass the episode 1 video and its simplified Chinese ASS file.');
const name = 'aria01-opening90';
const publicDir = path.resolve('data/local/screenings', name);
const privateDir = path.resolve('data/local/vision', name);
for (const dir of [publicDir, privateDir]) mkdirSync(dir, { recursive: true });
const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin','-hide_banner','-loglevel','error','-y',...args]);
const video = path.join(publicDir, 'video.mp4');
ffmpeg(['-i', movie, '-t','90','-map','0:v:0','-map','0:a:0','-vf','scale=960:-2','-c:v','libx264',
  '-pix_fmt','yuv420p','-preset','veryfast','-crf','22','-threads','4','-c:a','aac','-b:a','160k','-movflags','+faststart',video]);
const bytes = Uint8Array.from(readFileSync(subtitles));
const cues = parseSubtitles(decodeSubtitles(bytes.buffer), path.basename(subtitles))
  .map(c => ({start:c.start+1, end:Math.min(c.end+1,90), text:c.text})).filter(c=>c.start<c.end);
writeFileSync(path.join(publicDir,'captions.vtt'),webVtt(cues));
const windows = [
  [0,14,[2.6,3.5,6.6,9.1,12.45,12.8,13.5]],
  [14,17.7,[14.3,16,17.6]],
  [17.7,40,[19.2,21,25,29,34,38.8]],
  [40,60,[41,45,49,54,58.8]],
  [60,76,[60.4,62,65.5,69.8,72,74.5]],
  [76,90,[76.5,78.3,81.3,84.6,87,89.4]],
];
const segments = windows.map(([start,end,times],i) => ({
  id: 'part-'+(i+1), start,end,
  captions:cues.filter(c=>c.start<end && c.end>start)
    .map(c=>({start:Math.max(start,c.start),end:Math.min(end,c.end),text:c.text})),
  frames: times.map(at => {
    const file = Math.round(at*1000)+'.jpg';
    ffmpeg(['-ss',String(at),'-i',video,'-frames:v','1','-vf','scale=640:-2','-q:v','4',path.join(privateDir,file)]);
    const sha256 = createHash('sha256').update(readFileSync(path.join(privateDir,file))).digest('hex');
    return {at,file,sha256};
  }),
}));
const version = createHash('sha256').update(JSON.stringify(segments)).digest('hex').slice(0,20);
writeFileSync(path.join(privateDir,'input.json'),JSON.stringify({version,segments},null,2));
writeFileSync(path.join(publicDir,'source.json'),JSON.stringify({title:'水星领航员 第1集 · 开场 90 秒',video_id:name,
  source_version:version,vision_trial:true}));
console.log({version,segments:segments.length,frames:segments.reduce((n,s)=>n+s.frames.length,0),cues:cues.length});
