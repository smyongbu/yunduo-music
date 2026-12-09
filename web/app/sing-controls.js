import { vocalPresets } from './sing-comparison.js';

export function mountStageControls(page) {
  const bar=page.querySelector('.playback-bar');
  const tune=document.createElement('button'), retry=document.createElement('button');
  tune.className='stage-tool tune'; tune.textContent='调音'; tune.setAttribute('aria-expanded','false');
  retry.className='stage-tool retry'; retry.textContent='重唱';
  tune.hidden=retry.hidden=true;
  const settings=document.createElement('section');
  settings.className='latency-popover'; settings.hidden=true;
  settings.innerHTML=`<div class="vocal-presets" role="group" aria-label="人声美化预设">${Object.entries(vocalPresets).map(([id,preset])=>
      `<button type="button" data-preset="${id}" aria-pressed="false">${preset.name}</button>`
    ).join('')}</div>
    <label>混响<input type="range" min="0" max="100" value="0" aria-label="混响强度"><output>0%</output></label>
    <label class="monitor-switch">实时耳返<input type="checkbox" role="switch" aria-label="实时耳返" aria-describedby="monitorHint"></label>
    <small id="monitorHint" class="monitor-hint" hidden>戴上耳机，录音时可听到处理后的人声</small>
    <label class="microphone-field">麦克风<select aria-label="麦克风"><option value="">自动</option></select></label>
    <small class="microphone-status" aria-live="polite" hidden></small>`;
  const listen=settings.querySelector('.monitor-switch input');
  const monitorHint=settings.querySelector('#monitorHint');
  listen.addEventListener('change',()=>{monitorHint.hidden=!listen.checked;});
  tune.addEventListener('click',()=>{
    bar.querySelector('[data-mode="原唱"]').setAttribute('aria-expanded','false');
  });
  bar.append(tune,retry,settings);
  return {tune,retry,settings};
}

export function showMicrophones(select, devices, selected) {
  const options = [new Option('自动', '')];
  for (const device of devices) options.push(new Option(device.label, String(device.id)));
  if (selected && !options.some(option => option.value === selected)) {
    const missing = new Option('所选麦克风已断开', selected);
    missing.disabled = true;
    options.push(missing);
  }
  select.replaceChildren(...options);
  select.value = selected;
}
