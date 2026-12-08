import { uiText } from './i18n.ts';

type InputDevice = Pick<MediaDeviceInfo, 'deviceId' | 'label' | 'kind'>;

export function physicalInputs(devices: InputDevice[]) {
  return devices.filter(device => device.kind === 'audioinput' && device.label && device.deviceId &&
    device.deviceId !== 'default' && device.deviceId !== 'communications');
}

function isBuiltinMic(label: string): boolean {
  return !/iphone|continuity|连续互通|接續互通|airpods|bluetooth|headset|\bUSB\b/i.test(label) &&
    /macbook|imac|built[ -]?in|内[置建]|內[置建]/i.test(label) &&
    /mic|麦克风|麥克風|マイク/i.test(label);
}

export function builtinMicrophone(devices: InputDevice[]): string | undefined {
  const builtin = physicalInputs(devices).filter(device => isBuiltinMic(device.label));
  return (builtin.find(device => /macbook|imac/i.test(device.label)) ?? builtin[0])?.deviceId;
}

export function setupMicrophone(select: HTMLSelectElement, settings: HTMLElement) {
  const mac = /Mac/.test(navigator.platform) && navigator.maxTouchPoints <= 1;
  const key = 'viewing-companion.microphone';
  let preference = '';
  try { preference = localStorage.getItem(key) || ''; } catch { /* Session-only selection. */ }
  const autoLabel = mac ? '自动选择 Mac 内建麦克风' : '浏览器默认麦克风';
  function deviceOption(text: string, id: string) {
    const option = new Option('', id);
    uiText(option, text);
    return option;
  }
  function listDevices() {
    return navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  }
  async function refresh() {
    const inputs = physicalInputs(await listDevices());
    select.replaceChildren(deviceOption(autoLabel, ''));
    if (mac) select.add(deviceOption('使用浏览器默认麦克风（可能连接 iPhone）', 'default'));
    for (const device of inputs) select.add(new Option(device.label, device.deviceId));
    if (preference && !Array.from(select.options).some(option => option.value === preference))
      select.add(deviceOption('已选设备当前不可用', preference));
    select.value = preference;
  }
  settings.addEventListener('toggle', () => { if (settings.matches(':popover-open')) void refresh(); });
  navigator.mediaDevices?.addEventListener('devicechange', refresh);
  void refresh();
  select.addEventListener('change', () => {
    preference = select.value;
    try { localStorage.setItem(key, preference); } catch { /* Session-only selection. */ }
  });
  return {
    async open(constraints: MediaTrackConstraints, cancelled: () => boolean): Promise<MediaStream | undefined> {
      const autoBuiltin = mac && !preference;
      let id = preference === 'default' ? undefined : preference || undefined;
      if (autoBuiltin) {
        id = builtinMicrophone(await listDevices());
        if (cancelled()) return;
        if (!id) throw new Error('还无法识别 Mac 内建麦克风。请在浏览器的本站权限中允许麦克风，再重试。也可以在本页设置的「录音设备」里选择具体的麦克风。');
      }
      if (cancelled()) return;
      // Even a brief probe of the default device can wake a Continuity microphone.
      if (id && !navigator.mediaDevices.getSupportedConstraints().deviceId)
        throw new Error('当前浏览器不支持指定麦克风。请换用支持录音设备选择的浏览器。');
      const stream = await navigator.mediaDevices.getUserMedia({ video:false, audio:{
        ...constraints, echoCancellation:true, noiseSuppression:true, ...(id ? {deviceId:{exact:id}} : {}),
      }});
      if (cancelled()) { stream.getTracks().forEach(track => track.stop()); return; }
      if (autoBuiltin) {
        const track = stream.getAudioTracks()[0];
        const actual = track?.getSettings().deviceId;
        if (!track || (actual ? actual !== id : !isBuiltinMic(track.label))) {
          stream.getTracks().forEach(track => track.stop());
          throw new Error('浏览器返回的录音设备与 Mac 内建麦克风不符。请在设置中选择具体的麦克风。');
        }
      }
      return stream;
    },
  };
}
