import { display, uiText } from './i18n';
import { requestJSON, type CompanionPersona, type RoleSelection } from './api';

interface FileCard extends CompanionPersona { notes: string }
interface RoleCatalog { cards: FileCard[]; default: string | null; errors: string[] }
const sessionKey = 'viewing-companion.roles.v1';
const legacyKey = 'viewing-companion.persona.v1';
const limits = { name: 32, appearance: 600, personality: 1000, style: 1000 };
const keys = Object.keys(limits) as (keyof CompanionPersona)[];

function readStored(key: string) {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null'); }
  catch { return null; }
}

function validEdits(value: unknown): Partial<CompanionPersona> {
  const edits: Partial<CompanionPersona> = {};
  if (!value || typeof value !== 'object') return edits;
  for (const key of keys) {
    const text = (value as Partial<CompanionPersona>)[key];
    if (typeof text === 'string' && text.length <= limits[key] && (key !== 'name' || text.trim())) {
      edits[key] = text.trim();
    }
  }
  return edits;
}

export function setupPersonaEditor(apply: (role: RoleSelection | undefined, message?: string) => void) {
  const dialog = document.querySelector<HTMLDialogElement>('#persona-editor')!;
  const form = dialog.querySelector('form')!;
  const fields = form.querySelector('fieldset')!;
  const picker = form.elements.namedItem('file') as HTMLSelectElement;
  const reset = form.querySelector<HTMLButtonElement>('[data-reset]')!;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const status = form.querySelector<HTMLElement>('#role-status')!;
  const notes = form.querySelector<HTMLDetailsElement>('#role-notes')!;
  const stored = readStored(sessionKey);
  const edits = new Map<string, Partial<CompanionPersona>>(
    Object.entries(stored?.edits ?? {}).map(([name, values]) => [name, validEdits(values)]),
  );
  let selected: string | undefined = stored?.selected;
  let legacy = stored ? null : readStored(legacyKey);
  let cards = new Map<string, FileCard>();
  let loading: Promise<void> | undefined;

  function field(key: keyof CompanionPersona) {
    return form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement;
  }
  function persist(): boolean {
    try {
      sessionStorage.setItem(sessionKey, JSON.stringify({ selected, edits: Object.fromEntries(edits) }));
      sessionStorage.removeItem(legacyKey);
      return true;
    } catch { return false; }
  }
  function publish(message?: string) {
    apply(selected ? { name: selected, overrides: edits.get(selected) ?? {} } : undefined, message);
  }
  function showStatus(text: string) {
    uiText(status, text);
    status.hidden = !text;
  }
  function fill(useOriginal = false) {
    const base = cards.get(picker.value);
    fields.disabled = reset.disabled = submit.disabled = !base;
    const card = { ...base, ...(useOriginal ? {} : edits.get(picker.value)) };
    for (const key of keys) {
      field(key).value = card[key] ?? '';
      field(key).maxLength = limits[key];
    }
    field('name').setCustomValidity('');
    notes.hidden = !base?.notes;
    notes.querySelector('p')!.textContent = base?.notes ?? '';
  }
  async function loadCatalog() {
    const catalog = await requestJSON<RoleCatalog>('/api/roles', {cache: 'no-store'});
    cards = new Map(catalog.cards.map(card => [card.name, card]));
    if (!selected || !cards.has(selected)) selected = catalog.default ?? undefined;
    // Migrate the old editor's full snapshot into field-level overrides.
    const oldBase = cards.get('肥宅鱼');
    if (legacy && oldBase) {
      const migrated = validEdits(legacy);
      for (const key of keys) if (migrated[key] === oldBase[key]) delete migrated[key];
      edits.set(oldBase.name, migrated);
      legacy = null;
      persist();
    }
    publish();
    showStatus([...(cards.size ? [] : ['请在项目 roles 文件夹中添加角色名.md，然后重新打开面板。']), ...catalog.errors].join(' '));
  }
  function refresh() {
    loading ??= loadCatalog().finally(() => { loading = undefined; });
    return loading;
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-edit-persona]')) {
    button.addEventListener('click', async () => {
      try { await refresh(); }
      catch { showStatus('角色卡目录读取失败，请检查本地服务后重新打开面板。'); }
      picker.replaceChildren(...Array.from(cards.keys(), name => new Option(name + '.md', name)));
      if (selected) picker.value = selected;
      fill();
      dialog.showModal();
    });
  }
  picker.addEventListener('change', () => fill());
  reset.addEventListener('click', () => fill(true));
  dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
  field('name').addEventListener('input', () => field('name').setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const base = cards.get(picker.value);
    if (!base) return;
    if (!field('name').value.trim()) {
      field('name').setCustomValidity(display('请给陪看伙伴起个名字。'));
      field('name').reportValidity();
      return;
    }
    const overrides: Partial<CompanionPersona> = {};
    for (const key of keys) {
      const value = field(key).value.trim();
      if (value !== base[key]) overrides[key] = value;
    }
    selected = base.name;
    edits.set(selected, overrides);
    dialog.close();
    publish(persist() ? '已保存人设，下次回答起生效。' : '人设已应用；浏览器未能保存本次修改。');
  });
  return refresh;
}
