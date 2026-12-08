import './player-pet.css';

function clamp(value: number, max: number) {
  return Math.min(Math.max(0, value), Math.max(0, max));
}

export function setupPlayerPet(avatar: HTMLElement, toggle: HTMLButtonElement, layer: HTMLElement, video: HTMLVideoElement) {
  const home = avatar.parentElement!;
  const skin = layer.parentElement!;
  const handle = layer.querySelector<HTMLButtonElement>('#pet-handle')!;
  const menu = layer.querySelector<HTMLElement>('#pet-menu')!;
  const close = menu.querySelector('button')!;
  let drag: {id: number; startX: number; startY: number; offsetX: number; offsetY: number} | null = null;
  let moved = false;
  let wasFullscreen = false;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let hop: Animation | undefined;
  let reactionTimer: number | undefined;

  function endReaction() {
    window.clearTimeout(reactionTimer);
    hop?.cancel();
    delete avatar.dataset.petReaction;
  }

  function pat() {
    endReaction();
    const v2 = avatar.dataset.modelVersion === 'v2';
    avatar.dataset.petReaction = v2 ? 'petted' : 'happy';
    if ((!v2 || !avatar.dataset.rendered) && !reducedMotion.matches) {
      hop = avatar.animate([
        {transform: 'none'},
        {transform: 'scale(1.035, .95)', offset: .18},
        {transform: 'translateY(-6%) rotate(-3deg)', offset: .45},
        {transform: 'scale(1.02, .97)', offset: .78},
        {transform: 'none'},
      ], {duration: 460, easing: 'ease-in-out'});
    }
    reactionTimer = window.setTimeout(endReaction, v2 ? 1100 : 700);
  }

  function hideMenu() {
    menu.hidden = true;
  }

  function dock() {
    if (layer.hidden) return;
    if (drag && handle.hasPointerCapture(drag.id)) handle.releasePointerCapture(drag.id);
    drag = null;
    hideMenu();
    endReaction();
    home.prepend(avatar);
    layer.hidden = true;
    toggle.setAttribute('aria-pressed', 'false');
  }

  toggle.addEventListener('click', () => {
    if (!layer.hidden) { dock(); return; }
    handle.append(avatar);
    layer.hidden = false;
    toggle.setAttribute('aria-pressed', 'true');
    handle.focus({preventScroll: true});
  });

  // Store the fraction of available travel so resizing and fullscreen keep the pet in bounds.
  function moveTo(left: number, top: number) {
    const roomX = layer.clientWidth - handle.offsetWidth;
    const roomY = layer.clientHeight - handle.offsetHeight;
    layer.style.setProperty('--pet-x', (100 * clamp(left, roomX) / Math.max(1, roomX)) + '%');
    layer.style.setProperty('--pet-y', (100 * clamp(top, roomY) / Math.max(1, roomY)) + '%');
  }

  handle.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    hideMenu();
    const rect = handle.getBoundingClientRect();
    moved = false;
    drag = {id: event.pointerId, startX: event.clientX, startY: event.clientY,
      offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top};
    handle.setPointerCapture(event.pointerId);
    event.stopPropagation();
  });
  handle.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3 && !moved) return;
    moved = true;
    const rect = layer.getBoundingClientRect();
    moveTo(event.clientX - rect.left - drag.offsetX, event.clientY - rect.top - drag.offsetY);
    event.stopPropagation();
  });
  handle.addEventListener('lostpointercapture', () => { drag = null; });

  function placeMenu(left: number, top: number) {
    menu.style.left = clamp(left, layer.clientWidth - menu.offsetWidth) + 'px';
    menu.style.top = clamp(top, layer.clientHeight - menu.offsetHeight) + 'px';
  }
  function showMenu(x: number, y: number) {
    menu.hidden = false;
    const rect = layer.getBoundingClientRect();
    placeMenu(x - rect.left, y - rect.top);
    close.focus({preventScroll: true});
  }
  handle.addEventListener('contextmenu', event => {
    event.preventDefault();
    event.stopPropagation();
    showMenu(event.clientX, event.clientY);
  });
  handle.addEventListener('click', event => {
    event.stopPropagation();
    if (event.button !== 0 || !menu.hidden || (moved && event.detail > 0)) return;
    pat();
  });
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = handle.getBoundingClientRect();
    showMenu(rect.left + rect.width / 2, rect.top + rect.height / 2);
  });
  handle.addEventListener('dblclick', event => event.stopPropagation());
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !event.composedPath().includes(menu)) hideMenu();
  }, true);
  menu.addEventListener('focusout', () => hideMenu());
  menu.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    hideMenu();
    handle.focus({preventScroll: true});
  });
  close.addEventListener('click', event => {
    event.stopPropagation();
    dock();
    if (wasFullscreen) skin.shadowRoot?.querySelector<HTMLElement>('media-container')?.focus({preventScroll: true});
    else toggle.focus({preventScroll: true});
  });

  function fullscreenChanged() {
    const full = document.fullscreenElement ?? (document as Document & {webkitFullscreenElement?: Element}).webkitFullscreenElement;
    const inPlayer = !!full && (full.contains(skin) || full === video || full.getRootNode() === skin.shadowRoot);
    if (wasFullscreen && !inPlayer) dock();
    wasFullscreen = inPlayer;
    hideMenu();
  }
  document.addEventListener('fullscreenchange', fullscreenChanged);
  document.addEventListener('webkitfullscreenchange', fullscreenChanged);
  video.addEventListener('webkitendfullscreen', dock);
  new ResizeObserver(() => { if (!menu.hidden) placeMenu(menu.offsetLeft, menu.offsetTop); }).observe(layer);

  return () => {
    toggle.hidden = avatar.dataset.role !== '肥宅鱼';
    if (toggle.hidden) dock();
  };
}
