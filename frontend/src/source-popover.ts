import { uiAttribute, uiText } from './i18n';

let nextId = 0;

export function sourcePopover(entries: HTMLElement[]): HTMLElement {
  const control = document.createElement('div');
  control.className = 'reply-sources';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'source-trigger';
  uiText(button, '出处 ');
  const count = document.createElement('span');
  count.textContent = String(entries.length);
  button.append(count);

  const card = document.createElement('div');
  card.className = 'source-card';
  card.id = `reply-sources-${++nextId}`;
  card.popover = 'auto';
  card.setAttribute('role', 'region');
  uiAttribute(card, 'aria-label', '这条回复的出处');
  card.append(...entries);
  button.popoverTargetElement = card;
  button.setAttribute('aria-controls', card.id);
  button.style.setProperty('anchor-name', '--' + card.id);
  card.style.setProperty('position-anchor', '--' + card.id);
  button.setAttribute('aria-expanded', 'false');

  let leaveTimer: number | undefined;
  const cancelLeave = () => window.clearTimeout(leaveTimer);
  const isOpen = () => card.matches(':popover-open');
  card.addEventListener('beforetoggle', (event: ToggleEvent) => {
    const open = event.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (!open) {
      cancelLeave();
      delete card.dataset.pinned;
    }
  });
  button.addEventListener('pointerenter', event => {
    cancelLeave();
    if (event.pointerType === 'mouse' && !document.querySelector('.source-card[data-pinned]:popover-open')) card.showPopover();
  });
  card.addEventListener('pointerenter', cancelLeave);
  const leave = () => {
    cancelLeave();
    leaveTimer = window.setTimeout(() => {
      if (isOpen() && !card.hasAttribute('data-pinned') && !card.matches(':focus-within')) card.hidePopover();
    }, 220);
  };
  card.addEventListener('pointerleave', leave);
  button.addEventListener('pointerleave', leave);
  button.addEventListener('click', event => {
    event.preventDefault(); // The first click pins an existing hover preview.
    cancelLeave();
    if (card.hasAttribute('data-pinned')) card.hidePopover();
    else {
      card.showPopover();
      card.dataset.pinned = '';
    }
  });
  control.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !control.contains(event.relatedTarget) && isOpen()) card.hidePopover();
  });
  control.append(button, card);
  return control;
}
