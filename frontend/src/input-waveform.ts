// Each bar represents 50 ms of audio, independent of the display's refresh rate.
const barDurationMs = 50;

// Meter the same input as the recorder. The analyser has no speaker output.
export function drawInputWaveform(canvas: HTMLCanvasElement, stream: MediaStream): () => void {
  const paint = canvas.getContext('2d');
  if (!paint) return () => {};
  let audio: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  try {
    audio = new AudioContext();
    analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    void audio.resume().catch(() => {});
  } catch {
    // Recording can continue even if the browser cannot initialise Web Audio.
  }

  const samples = new Float32Array(1024);
  const history: number[] = [];
  let width = 0, height = 0;
  const sizeObserver = new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    height = entry.contentRect.height;
  });
  sizeObserver.observe(canvas);
  let theme: string | null = null;
  let frame = 0;
  let lastBucket: number | undefined;
  let peak = 0;
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw);
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    const pixels = Math.round(width * scale), rows = Math.round(height * scale);
    if (canvas.width !== pixels || canvas.height !== rows) {
      canvas.width = pixels;
      canvas.height = rows;
      theme = null; // Resizing a canvas resets its drawing state.
    }
    const currentTheme = document.documentElement.dataset.theme ?? '';
    if (theme !== currentTheme) {
      theme = currentTheme;
      paint.setTransform(scale, 0, 0, scale, 0, 0);
      paint.lineWidth = 2.6;
      paint.lineCap = 'round';
      paint.strokeStyle = getComputedStyle(canvas).color;
    }
    analyser?.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const rms = Math.sqrt(energy / samples.length);
    const level = Math.min(1, (2.5 * Math.max(0, rms - 0.002)) ** 0.75);
    const count = Math.max(1, Math.floor(width / 5));
    const bucket = Math.floor(now / barDurationMs);
    if (lastBucket !== undefined && bucket > lastBucket) {
      history.push(peak);
      const missed = Math.min(count, bucket - lastBucket - 1);
      for (let i = 0; i < missed; i++) history.push(0);
      if (history.length > count) history.splice(0, history.length - count);
      peak = 0;
    }
    lastBucket = bucket;
    peak = Math.max(peak, level);

    // Interpolate at the current display frame while keeping quiet dots stationary.
    const phase = (now % barDurationMs) / barDurationMs;
    paint.clearRect(0, 0, width, height);
    paint.beginPath();
    for (let i = 0; i < count; i++) {
      const index = history.length - count + i;
      const from = history[index] ?? 0;
      const to = i === count - 1 ? peak : history[index + 1] ?? 0;
      const amplitude = from + (to - from) * phase;
      const x = (i + 0.5) * width / count;
      const half = Math.max(0.08, amplitude * (height / 2 - 2));
      paint.moveTo(x, height / 2 - half);
      paint.lineTo(x, height / 2 + half);
    }
    paint.stroke();
  };
  frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    sizeObserver.disconnect();
    if (audio) void audio.close().catch(() => {});
    paint.clearRect(0, 0, canvas.width, canvas.height);
  };
}
