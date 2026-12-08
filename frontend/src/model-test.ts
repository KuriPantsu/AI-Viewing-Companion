import { setupLanguage, uiText } from './i18n';
import './model-test.css';
import { mountWhaleV2 } from './whale-v2';

setupLanguage();

const preview = document.querySelector<HTMLElement>('#preview')!;
const controls = document.querySelector<HTMLFieldSetElement>('#expressions')!;
const buttons = controls.querySelectorAll<HTMLButtonElement>('button[data-emotion]');
const status = document.querySelector<HTMLElement>('#status')!;
const retry = document.querySelector<HTMLAnchorElement>('#retry')!;
const idleMotion = document.querySelector<HTMLInputElement>('#idle-motion')!;

const tailMotion = document.querySelector<HTMLInputElement>('#tail-motion')!;
const mouth = document.querySelector<HTMLInputElement>('#mouth-opening')!;
tailMotion.checked = !matchMedia('(prefers-reduced-motion: reduce)').matches;

function showError(message: string) {
  controls.disabled = true;
  uiText(status, message);
  retry.hidden = false;
}

preview.querySelector('canvas')!.addEventListener('webglcontextlost', () => {
  showError('动画渲染已中断，请重新加载。');
});

mountWhaleV2(preview, {
  tail: () => tailMotion.checked,
  idle: () => idleMotion.checked,
  mouth: () => mouth.valueAsNumber,
  onPose(name) {
    preview.dataset.emotion = name;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.emotion === name));
  },
}).then(select => {
  for (const button of buttons) button.addEventListener('click', () => select(button.dataset.emotion!));
  controls.disabled = false;
  status.textContent = '';
}).catch(() => {
  showError('动画加载失败，请检查 WebGL2 支持和本地模型文件。');
});
