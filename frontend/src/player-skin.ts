import { display } from './i18n';
import '@videojs/html/video/skin';
import { VideoSkinElement } from '@videojs/html/video';
import controlStyles from './player-controls.css?inline';

// Reuse the player's controls so dragging, shortcuts and fullscreen use the same media state.
const template = VideoSkinElement.template!.cloneNode(true) as HTMLTemplateElement;
// Project the companion inside the same media-container that goes fullscreen.
const petSlot = document.createElement('slot');
petSlot.name = 'pet';
template.content.querySelector('media-container')!.append(petSlot);
const primary = template.content.querySelector('.video-controls-primary')!;
const time = primary.querySelector('.video-time-slider-group')!;
primary.prepend(time.querySelector('media-time-slider')!);
primary.insertBefore(time, primary.querySelector('media-mute-button'));
const captions = primary.querySelector('media-captions-button')!;
const captionHint = captions.nextElementSibling!;
time.after(captions, captionHint);

const volume = primary.querySelector('media-volume-slider')!;
volume.setAttribute('step', '1');
const value = document.createElement('media-slider-value');
value.setAttribute('aria-hidden', 'true');
volume.append(value);

const style = document.createElement('style');
style.textContent = controlStyles;
template.content.append(style);

class ViewingVideoSkin extends VideoSkinElement {
  static template = template;

  private syncLabels = () => {
    const root = this.shadowRoot!;
    root.querySelector('.video-controls-settings-button')!.setAttribute('aria-label', display('播放器设置'));
    root.querySelector('media-volume-popover')!.setAttribute('aria-label', display('视频原声'));
    root.querySelector('media-volume-slider')!.label = display('视频原声');
    if (!matchMedia('(hover: hover)').matches) root.querySelector('media-mute-button')!.label = display('视频原声音量');
  };

  connectedCallback() {
    super.connectedCallback();
    this.syncLabels();
    document.addEventListener('ui-language-change', this.syncLabels);
  }

  disconnectedCallback() {
    document.removeEventListener('ui-language-change', this.syncLabels);
    super.disconnectedCallback();
  }

  constructor() {
    super();
    const speaker = this.shadowRoot!.querySelector('media-mute-button')!;
    const popup = this.shadowRoot!.querySelector('media-volume-popover')!;
    // A tap opens the fader on touchscreens. Platforms with locked volume keep native mute.
    speaker.addEventListener('click', event => {
      if (matchMedia('(hover: hover)').matches || popup.dataset.availability !== 'available') return;
      event.stopImmediatePropagation();
      popup.open = !popup.open;
    }, { capture: true });
  }
}
customElements.define('viewing-video-skin', ViewingVideoSkin);
