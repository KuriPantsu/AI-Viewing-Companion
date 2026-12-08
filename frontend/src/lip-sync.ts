// Speech playback stays on its HTMLAudioElement. Decode a separate copy for metering.
export const mouthFramesPerSecond = 30;

export function mouthLevel(rms: number): number {
  return Math.min(1, Math.max(0, (rms - .012) * 7));
}

export async function measureSpeech(blob: Blob): Promise<Float32Array> {
  const decoder = new OfflineAudioContext(1, 1, 24000);
  const wav = await decoder.decodeAudioData(await blob.arrayBuffer());
  const samples = wav.getChannelData(0);
  const window = wav.sampleRate / mouthFramesPerSecond;
  const levels = new Float32Array(Math.ceil(samples.length / window));
  for (let i = 0; i < levels.length; i++) {
    const start = Math.floor(i * window);
    const end = Math.min(samples.length, Math.floor((i + 1) * window));
    let energy = 0;
    for (let j = start; j < end; j++) energy += samples[j] * samples[j];
    const rms = Math.sqrt(energy / Math.max(1, end - start));
    levels[i] = mouthLevel(rms);
  }
  return levels;
}
