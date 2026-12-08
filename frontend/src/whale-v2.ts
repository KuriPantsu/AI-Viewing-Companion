import { animateWhale, loadWhaleRig } from './whale';

interface AnimationControls {
  tail: () => boolean;
  idle: () => boolean;
  mouth: () => number;
  pose?: () => string;
  onPose?: (name: string) => void;
}

// Cycles per second, excursion and resting angle. Negative angles lower the fin.
const tailRhythms: Record<string, readonly [number, number, number]> = {
  idle: [.48, .37, 0], listening: [.32, .25, .05], thinking: [.26, .20, -.06],
  ready: [.56, .39, .06], happy: [1.65, .64, .12], sad: [.30, .19, -.37],
  doubtful: [.44, .37, .04], surprised: [.66, .41, 0], petted: [1.9, .76, .05],
};
const slap = [[0, 0], [.24, 1], [.35, .96], [.49, -1], [.62, -.79], [.85, .26], [1.08, 0]];

function smooth(t: number) { return t*t*(3-2*t); }

function slapAt(time: number, initial: number) {
  for (let i=1; i<slap.length; i++) {
    const [end, b] = slap[i];
    if (time <= end) {
      const [start, previous] = slap[i-1];
      const a = i === 1 ? initial : previous;
      return a + (b-a) * smooth((time-start)/(end-start));
    }
  }
  return 0;
}

export async function mountWhaleV2(stage: HTMLElement, controls: AnimationControls, signal?: AbortSignal) {
  const canvas = stage.querySelector('canvas')!;
  const rig = await loadWhaleRig(canvas, '/models/feizhaiyu-v2/', 'FeizhaiyuV2.model3.json', signal);
  signal?.throwIfAborted();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const current = {...rig.poses.idle.values};
  const velocity: Record<string, number> = Object.fromEntries(Object.keys(current).map(id => [id, 0]));
  let selected = 'idle', standing = 'idle', elapsed = 0;
  let phase = 0, idleTime = 0, tail = 0, startTail = 0, slapping = false;
  let frequency = .48, amplitude = .37, bias = 0;
  let stillPose = '', stillMouth = -1;
  let previous = 0;

  function select(name: string, trigger = true) {
    if (!Object.hasOwn(rig.poses, name)) name = 'idle';
    stillPose = '';
    selected = name;
    if (name !== 'petted') standing = name;
    elapsed = 0;
    slapping = trigger && name === 'surprised';
    startTail = tail;
    if (name === 'petted') phase = 0;
    controls.onPose?.(name);
  }

  const poseFromHost = controls.pose;
  if (poseFromHost) {
    const sync = (records: MutationRecord[]) => {
      const pose = poseFromHost();
      const pat = pose === 'petted' && records.some(record => record.attributeName === 'data-pet-reaction');
      if (pose !== selected || pat) select(pose);
    };
    const observer = new MutationObserver(sync);
    observer.observe(stage, {attributes:true, attributeFilter:['data-emotion','data-pet-reaction','data-voice-state']});
    signal?.addEventListener('abort', () => observer.disconnect(), {once:true});
    select(poseFromHost());
  }
  animateWhale(stage, now => {
    // Draw each display frame during a gesture. Settled secondary motions can
    // run at 30 Hz, allowing for fractional vsync timestamps.
    if (previous && elapsed > rig.poses[selected].duration/1000+.1 && now-previous < 1000/30-1) return false;
    const dt = previous ? Math.min(.1,(now-previous)/1000) : 0;
    previous = now;
    elapsed += dt;
    if (!poseFromHost && selected === 'petted' && elapsed >= 1.10) select(standing, false);
    const pose = rig.poses[selected];
    const finished = reduced.matches || elapsed >= pose.duration/1000+.1;
    const mouth = controls.mouth();
    const still = !controls.tail() && !controls.idle() && finished;
    if (still && stillPose === selected && stillMouth === mouth) return false;
    stillPose = still ? selected : '';
    stillMouth = mouth;
    // An exact critically damped step retains velocity on a second click.
    // Eyes and lips lead the gesture, followed by the head and finally the arm.
    for (const [id, end] of Object.entries(pose.values)) {
      if (finished) {
        current[id] = end;
        velocity[id] = 0;
      } else {
        const rate = id === 'ParamHand' ? 14 : id === 'ParamAngleZ' ? 18 : 26;
        const delta = current[id]-end;
        const slope = velocity[id]+rate*delta;
        const decay = Math.exp(-rate*dt);
        current[id] = end+(delta+slope*dt)*decay;
        velocity[id] = (velocity[id]-rate*slope*dt)*decay;
      }
      rig.set(id,current[id]);
    }

    const [speed, extent, center] = tailRhythms[selected];
    const follow = 1-Math.exp(-dt*10);
    frequency += (speed-frequency)*follow;
    amplitude += (extent-amplitude)*follow;
    bias += (center-bias)*follow;
    if (controls.tail()) {
      phase += dt*frequency*Math.PI*2;
      const wave = bias+amplitude*Math.sin(phase);
      if (slapping && elapsed <= 1.08) tail = slapAt(elapsed,startTail);
      else tail += (wave-tail)*(1-Math.exp(-dt*24));
    } else { tail = 0; phase = 0; }
    rig.set('ParamTailSwing',tail);
    idleTime = controls.idle() ? idleTime+dt : 0;
    const blink = smooth(Math.min(1,Math.abs(idleTime%4.15-3.2)/.135));
    rig.set('ParamEyeLOpen',current.ParamEyeLOpen*blink);
    rig.set('ParamEyeROpen',current.ParamEyeROpen*blink);
    rig.set('ParamBreath',.5-.5*Math.cos(idleTime*1.7));
    rig.set('ParamMouthOpenY',current.ParamMouthOpenY+(1-current.ParamMouthOpenY)*mouth);
    rig.set('ParamMouthWidth',current.ParamMouthWidth+(13-current.ParamMouthWidth)*mouth);
    rig.render(dt);
    return true;
  }, signal);
  return select;
}
