import '@videojs/html/video/player';
import './player-skin';

/** Keep playback operations separate from Q&A so other players can be adapted later. */
export class BrowserPlayer {
  private objectUrl: string | null = null;
  constructor(readonly element: HTMLVideoElement) {}

  get time(): number { return Number.isFinite(this.element.currentTime) ? this.element.currentTime : 0; }
  get duration(): number { return Number.isFinite(this.element.duration) ? this.element.duration : 0; }
  get ready(): boolean { return this.element.readyState >= 1 && !this.element.error; }
  pause(): void { this.element.pause(); }
  seek(seconds: number): void {
    if (this.ready) this.element.currentTime = Math.min(Math.max(0, seconds), this.duration);
  }
  load(url: string): void {
    this.pause();
    if (this.objectUrl) { URL.revokeObjectURL(this.objectUrl); this.objectUrl = null; }
    this.element.src = url;
    this.element.load();
  }
  loadFile(file: File): void {
    this.load(URL.createObjectURL(file));
    this.objectUrl = this.element.src;
  }
  destroy(): void {
    this.pause();
    this.element.removeAttribute('src');
    this.element.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }
}
