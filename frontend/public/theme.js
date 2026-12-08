// Both pages load this before the first paint, including on a cold start.
(() => {
  const key = 'viewing-companion.theme';
  const root = document.documentElement;
  const browserColor = document.querySelector('meta[name="theme-color"]');
  let button;

  function apply(theme) {
    const light = theme === 'light';
    root.dataset.theme = light ? 'light' : 'dark';
    browserColor.content = light ? '#ffffff' : '#101826';
    if (button) {
      const label = root.lang === 'en'
        ? (light ? 'Switch to dark theme' : 'Switch to light theme')
        : (light ? '切换到深色主题' : '切换到浅色主题');
      button.title = label;
      button.setAttribute('aria-label', label);
      button.querySelector('use').setAttribute('href', light ? '/ui-icons.svg#moon' : '/ui-icons.svg#sun');
    }
  }

  function restore() {
    try { apply(localStorage.getItem(key)); }
    catch { apply(root.dataset.theme); }
  }

  restore();
  document.addEventListener('DOMContentLoaded', () => {
    button = document.getElementById('theme-toggle');
    apply(root.dataset.theme);
    button.addEventListener('click', () => {
      const next = root.dataset.theme === 'light' ? 'dark' : 'light';
      apply(next);
      try { localStorage.setItem(key, next); }
      catch { /* The current page can still switch when storage is unavailable. */ }
    });
  });
  document.addEventListener('ui-language-change', () => apply(root.dataset.theme));
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
})();
