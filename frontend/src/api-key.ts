import { requestJSON, ResponseError, type ServiceStatus } from './api';
import { uiText } from './i18n';
import './api-key.css';

export function setupApiKey(statusUrl: string, onStatus: (status: ServiceStatus) => void) {
  const form = document.querySelector<HTMLFormElement>('#deepseek-config')!;
  const panel = form.closest<HTMLElement>('[popover]')!;
  form.innerHTML = `
    <div class="key-heading"><label for="deepseek-key">DeepSeek API Key</label>
      <span id="key-status" role="status">检查 DeepSeek…</span>
      <button type="button" class="key-edit" hidden>更换</button>
    </div>
    <div class="key-editor" hidden>
      <div class="key-entry">
        <input id="deepseek-key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false"
          placeholder="粘贴 API Key" aria-describedby="key-hint" required />
        <button class="key-save" type="submit">保存</button>
      </div>
      <small id="key-hint">保存在本项目的 .env 文件中，同看与通话共用。</small>
    </div>
    <small class="key-managed-hint" hidden>请在启动服务的环境中更换 Key，然后重启服务。</small>
    <p class="key-error" role="alert" hidden></p>`;
  const statusLabel = form.querySelector<HTMLElement>('#key-status')!;
  const editor = form.querySelector<HTMLElement>('.key-editor')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const edit = form.querySelector<HTMLButtonElement>('.key-edit')!;
  const save = form.querySelector<HTMLButtonElement>('.key-save')!;
  const error = form.querySelector<HTMLElement>('.key-error')!;
  const managedHint = form.querySelector<HTMLElement>('.key-managed-hint')!;
  let configured: boolean | undefined;
  let managed = false;
  let editing = false;
  let saving = false;
  let revision = 0;

  function render() {
    managedHint.hidden = !managed;
    editor.hidden = configured === undefined || managed || (configured && !editing);
    edit.hidden = !configured || managed;
    edit.disabled = input.disabled = save.disabled = saving;
    uiText(edit, editing ? '取消' : '更换');
    uiText(save, saving ? '保存中…' : '保存');
    uiText(statusLabel, managed ? '由环境变量管理' : configured === undefined ? '服务未连接' : configured ? '已配置' : '未配置');
  }

  function update(status: ServiceStatus | null) {
    revision++;
    const next = status?.api_key_configured;
    const fromEnv = !!status?.api_key_from_env;
    if (next !== configured || fromEnv !== managed) {
      editing = false;
      input.value = '';
      error.hidden = true;
    }
    configured = next;
    managed = fromEnv;
    render();
  }

  async function refresh() {
    if (saving) return;
    const current = revision;
    try {
      const status = await requestJSON<ServiceStatus>(statusUrl, {cache:'no-store'});
      if (current !== revision || (configured === status.api_key_configured && managed === !!status.api_key_from_env)) return;
      update(status);
      onStatus(status);
    } catch { /* The normal service connection controls handle offline status. */ }
  }

  function open() {
    panel.showPopover();
    if (!editor.hidden) input.focus();
  }

  edit.addEventListener('click', () => {
    editing = !editing;
    input.value = '';
    error.hidden = true;
    render();
    if (editing) input.focus();
  });
  input.addEventListener('input', () => { error.hidden = true; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || editor.hidden) return;
    const key = input.value.trim();
    if (!/^[A-Za-z0-9_.-]{1,512}$/.test(key)) {
      uiText(error, 'API Key 格式不正确。');
      error.hidden = false;
      input.focus();
      return;
    }
    revision++;
    saving = true;
    error.hidden = true;
    render();
    try {
      const status = await requestJSON<ServiceStatus>('/api/settings/deepseek-key', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({api_key:key}),
        cache:'no-store', redirect:'error',
      });
      input.value = '';
      editing = false;
      update(status);
      onStatus(status);
    } catch (cause) {
      const code = cause instanceof ResponseError ? cause.status : 0;
      const messages: Record<number, string> = {
        403: '请从本机同看或通话页面保存。',
        409: 'API Key 由启动服务的环境变量管理。',
        422: 'API Key 格式不正确。',
        500: '无法更新本机配置文件。',
      };
      uiText(error, code === 404 || code === 405 ? '请重启本地服务以启用密钥设置。' : messages[code] ?? '保存失败，请检查本地服务后重试。');
      error.hidden = false;
    } finally {
      saving = false;
      render();
      if (panel.matches(':popover-open')) (editor.hidden ? edit : input).focus();
    }
  });
  function clearDraft() {
    input.value = '';
    editing = false;
    error.hidden = true;
    render();
  }
  panel.addEventListener('toggle', () => {
    if (panel.matches(':popover-open')) void refresh();
    else clearDraft();
  });
  window.addEventListener('pagehide', clearDraft);
  window.addEventListener('focus', refresh);
  return {update, open};
}
