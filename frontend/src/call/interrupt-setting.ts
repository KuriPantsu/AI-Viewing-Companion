export function setupAutoInterrupt(input: HTMLInputElement, change: (enabled: boolean) => void) {
  const key = 'call.autoInterrupt';
  try { input.checked = localStorage.getItem(key) !== 'off'; } catch { /* Use the page default. */ }
  input.addEventListener('change', () => {
    change(input.checked);
    try { localStorage.setItem(key, input.checked ? 'on' : 'off'); } catch { /* Session only. */ }
  });
  return input;
}
