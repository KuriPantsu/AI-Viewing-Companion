import { BlendMode, createMoc3Backend, createWebGl2Renderer } from '@doki-land/live2d-renderer';

interface Manifest {
  FileReferences: { Moc: string; Textures: string[]; Expressions: { Name: string; File: string }[] };
}
interface Expression { FadeInTime: number; Parameters: { Id: string; Value: number }[] }
export async function loadWhaleRig(canvas: HTMLCanvasElement, directory: string, manifestFile: string, signal?: AbortSignal) {
  async function asset(file: string): Promise<Response> {
    const response = await fetch(directory + file, {signal});
    if (!response.ok) throw new Error(`Model asset ${file}: ${response.status}`);
    return response;
  }
  const renderer = createWebGl2Renderer({alpha: true, antialias: false});
  const backend = createMoc3Backend();
  const manifest = await (await asset(manifestFile)).json() as Manifest;
  const refs = manifest.FileReferences;
  const [mocBytes, textures, expressions] = await Promise.all([
    asset(refs.Moc).then(r => r.arrayBuffer()),
    Promise.all(refs.Textures.map(async (file, index) => {
      const image = new Image();
      image.src = directory + file;
      await image.decode();
      return {index, image, width: image.width, height: image.height};
    })),
    Promise.all(refs.Expressions.map(async ({Name, File}) => {
      const expression = await (await asset(File)).json() as Expression;
      return [Name, {values: Object.fromEntries(expression.Parameters.map(p => [p.Id, p.Value])),
        duration: expression.FadeInTime * 1000}] as const;
    })),
  ]);
  signal?.throwIfAborted();
  await renderer.initialize(canvas);
  signal?.throwIfAborted();
  const model = await backend.createModel({
    format: 'moc3', url: directory, moc: refs.Moc, textures: refs.Textures, motionGroups: {}, expressions: [], hitAreas: [],
  }, {mocBytes});
  if (signal?.aborted) {
    backend.destroyModel(model);
    renderer.destroy();
    signal.throwIfAborted();
  }
  const poses = Object.fromEntries(expressions);
  // These paintings all use normal ink. Renderer 0.1.0 reads byte-sized MOC
  // blend flags as 32-bit entries, picking up unrelated data on larger rigs.
  for (const mesh of backend.getDrawables(model)) mesh.blendMode = BlendMode.Normal;
  renderer.resize(canvas.width, canvas.height);
  const pass = renderer.createModelDrawPass();
  pass.setTextures(textures);
  const identity = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  signal?.addEventListener('abort', () => {
    pass.destroy();
    renderer.destroy();
    backend.destroyModel(model);
  }, {once:true});
  return {
    poses,
    set: (id: string, value: number) => backend.setParameter(model, id, value),
    render(dt: number) {
      backend.updateModel(model, dt);
      renderer.beginFrame();
      pass.draw(backend.getDrawables(model), identity);
      renderer.endFrame();
    },
  };
}

/** The same stage may be docked, floating, or temporarily behind another persona. */
export function animateWhale(stage: HTMLElement, draw: (now: number) => boolean, signal?: AbortSignal) {
  const canvas = stage.querySelector('canvas')!;
  let frame = 0, visible = false;
  function tick(now: number) {
    frame = 0;
    if (!visible || document.hidden || stage.dataset.role !== '肥宅鱼') return;
    frame = requestAnimationFrame(tick);
    if (draw(now) && stage.dataset.rendered !== 'true') stage.dataset.rendered = 'true';
  }
  function wake() {
    if (!frame && visible && !document.hidden) frame = requestAnimationFrame(tick);
  }
  const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
  observer.observe(stage);
  const role = new MutationObserver(wake);
  role.observe(stage, {attributes:true, attributeFilter:['data-role']});
  document.addEventListener('visibilitychange', wake);
  function stop() {
    observer.disconnect();
    role.disconnect();
    document.removeEventListener('visibilitychange', wake);
    canvas.removeEventListener('webglcontextlost', stop);
    cancelAnimationFrame(frame);
    delete stage.dataset.rendered;
  }
  canvas.addEventListener('webglcontextlost', stop, {once:true});
  signal?.addEventListener('abort', stop, {once:true});
}

/** The HTML portrait remains visible until the first successful WebGL frame. */
export async function mountWhale(avatar: HTMLElement, mouthOpening: () => number, signal: AbortSignal) {
  const canvas = avatar.querySelector('canvas')!;
  const {poses, set, render} = await loadWhaleRig(canvas, '/models/feizhaiyu/', 'Feizhaiyu.model3.json', signal);
  signal.throwIfAborted();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const current = {...poses.idle.values};
  const paints = Object.keys(current).filter(id => id.startsWith('ParamPaint'));
  let from = {...current}, target = poses.idle, started = 0;
  let last = 0, idleTime = 0;
  let lastStillPose: string | null = null, lastMouth = 0;

  animateWhale(avatar, now => {
    if (now - last < 1000 / 25) return false;
    const dt = Math.min(.15, (now - last) / 1000);
    last = now;
    const animateIdle = !reduced.matches;
    idleTime = animateIdle ? idleTime + dt : 0;
    const state = avatar.dataset.petReaction ? 'happy' : avatar.dataset.emotion ?? 'idle';
    const pose = poses[state] ?? poses.idle;
    const mouth = mouthOpening();
    if (pose !== target) {
      from = {...current};
      target = pose;
      started = now;
      lastStillPose = null;
    }
    if (!animateIdle && lastStillPose === state && mouth === lastMouth) return false;
    const t = reduced.matches || !pose.duration ? 1 : Math.min(1, (now - started) / pose.duration);
    const ease = t * t * (3 - 2 * t);
    for (const [id, value] of Object.entries(pose.values)) {
      current[id] = t === 1 ? value : from[id] + (value - from[id]) * ease;
    }
    lastStillPose = !animateIdle && t === 1 ? state : null;
    lastMouth = mouth;
    const blink = Math.min(1, Math.abs(idleTime % 4.15 - 3.2) / .11);
    // Convert painting weights to ordered layer opacities. The rig uses the
    // same order to blend the registered mesh landmarks for every feature.
    let cumulative = Math.max(0, 1 - paints.reduce((sum, id) => sum + current[id], 0));
    for (const id of paints) {
      const weight = current[id];
      cumulative += weight;
      set(id, cumulative > 0 ? weight / cumulative : 0);
    }
    set('ParamAngleZ', current.ParamAngleZ);
    set('ParamNeutralInk', current.ParamNeutralInk);
    set('ParamEyeLOpen', blink);
    set('ParamEyeROpen', blink);
    set('ParamBreath', .5 - .5 * Math.cos(idleTime * 1.7));
    set('ParamMouthOpenY', mouth);
    render(dt);
    return true;
  }, signal);
}
