import { english } from './ui-english.ts';

type Label = { zh: string; en: string };
export type Copy = string | Label;
const textLabels = new WeakMap<Text, Label>();
const attributeLabels = new WeakMap<Element, Map<string, Label>>();
const preference = 'viewing-companion.ui-language';
let language: 'zh-CN' | 'en' = 'zh-CN';

export function label(source: Copy): Label {
  if (typeof source !== 'string') return source;
  const key = source.trim();
  const translated = Object.hasOwn(english, key) ? english[key] : undefined;
  return { zh: source, en: translated === undefined ? source : source.replace(key, () => translated) };
}

// Arguments are content by default. Only explicitly marked labels are translated.
export function format(template: string, ...args: (Copy | number)[]): Label {
  const pattern = label(template);
  function fill(locale: keyof Label) {
    return pattern[locale].replace(/\{(\d+)\}/g, (_, index) => {
      const arg = args[Number(index)];
      return typeof arg === 'object' ? arg[locale] : String(arg);
    });
  }
  return {zh: fill('zh'), en: fill('en')};
}

export function display(source: Copy): string {
  return label(source)[language === 'en' ? 'en' : 'zh'];
}

function bindText(node: Text, source: Copy) {
  const pair = label(source);
  if (pair.en !== pair.zh) textLabels.set(node, pair);
  else textLabels.delete(node);
  const value = display(pair);
  if (node.data !== value) node.data = value;
}

export function uiText(element: Element, source: Copy) {
  let node = element.firstChild;
  if (!(node instanceof Text) || node.nextSibling) {
    node = document.createTextNode('');
    element.replaceChildren(node);
  }
  bindText(node as Text, source);
}

export function uiFragment(source: Copy): Text {
  const node = document.createTextNode('');
  bindText(node, source);
  return node;
}

export function uiAttribute(element: Element, name: string, source: Copy) {
  let attributes = attributeLabels.get(element);
  if (!attributes) attributeLabels.set(element, attributes = new Map());
  attributes.set(name, label(source));
  element.setAttribute(name, display(source));
}

export function uiButtonLabel(button: HTMLElement, source: Copy) {
  uiAttribute(button, 'title', source);
  uiAttribute(button, 'aria-label', source);
}

export function setupLanguage() {
  const root = document.documentElement;
  const toggle = document.getElementById('language-toggle')!;
  const saved = () => {
    try { return localStorage.getItem(preference); } catch { return null; }
  };
  // Register authored HTML before the application inserts titles, messages or editable content.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && Object.hasOwn(english, node.data.trim())) bindText(node, node.data);
    if (node instanceof HTMLElement && node.id !== 'theme-toggle') {
      for (const attr of ['aria-label', 'placeholder', 'title']) {
        const value = node.getAttribute(attr);
        if (value && Object.hasOwn(english, value)) uiAttribute(node, attr, value);
      }
    }
  }

  function apply(value: string | null) {
    language = value === 'en' ? 'en' : 'zh-CN';
    root.lang = language;
    walker.currentNode = root;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) {
        const pair = textLabels.get(node);
        if (pair) node.data = display(pair);
      } else if (node instanceof Element) {
        attributeLabels.get(node)?.forEach((pair, key) => node.setAttribute(key, display(pair)));
      }
    }
    const inEnglish = language === 'en';
    toggle.textContent = inEnglish ? '中文' : 'EN';
    toggle.lang = inEnglish ? 'zh-CN' : 'en';
    toggle.title = inEnglish ? '切换到中文' : 'Switch to English';
    toggle.setAttribute('aria-label', toggle.title);
    const playerLocale = document.querySelector('media-i18n');
    if (playerLocale) playerLocale.lang = language;
    document.dispatchEvent(new Event('ui-language-change'));
  }

  apply(saved());
  toggle.addEventListener('click', () => {
    apply(language === 'en' ? 'zh-CN' : 'en');
    try { localStorage.setItem(preference, language); } catch { /* Current tab only. */ }
  });
  window.addEventListener('storage', event => {
    if (event.key === preference || event.key === null) apply(saved());
  });
}
