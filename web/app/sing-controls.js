import { vocalPresets } from './sing-comparison.js';

export function mountStageControls(page, setNoticeHint, monitorHelp='戴上耳机，录音时可听到处理后的人声') {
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
    <label>混响<input data-reverb type="range" min="0" max="100" value="0" aria-label="混响强度"><output>0%</output></label>
    <div class="microphone-section">
      <div class="microphone-header">
        <h3 id="microphoneHeading">麦克风</h3>
        <small id="microphoneHint" hidden></small>
      </div>
      <fieldset class="microphone-options" aria-labelledby="microphoneHeading" aria-describedby="microphoneHint"></fieldset>
      <small class="microphone-status" aria-live="polite" hidden></small>
    </div>
    <div class="monitor-controls">
      <label class="monitor-switch" hidden>
        <input type="checkbox" role="switch" aria-label="AI 降噪" data-deep-filter>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 11v3m4-7v11m4-14v17m4-10v6m4-5v2"/>
          <path d="M18.5 2c.3 2.6 1.1 3.5 3.5 4-2.4.5-3.2 1.4-3.5 4-.4-2.6-1.1-3.5-3.5-4 2.4-.5 3.1-1.4 3.5-4Z" fill="currentColor" stroke-width="1"/>
        </svg>
        AI 降噪
      </label>
      <label class="monitor-switch">
        <input type="checkbox" role="switch" aria-label="实时耳返" aria-describedby="monitorHint" data-monitor>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 15v-3a9 9 0 0 1 18 0v3"/>
          <rect x="3" y="12" width="5" height="9" rx="2.2"/>
          <rect x="16" y="12" width="5" height="9" rx="2.2"/>
        </svg>
        实时耳返
      </label>
    </div>
    <label>伴奏音量<input type="range" min="0" max="100" step="1" value="100" data-backing-volume aria-label="伴奏音量"><output>100%</output></label>
    <label>耳返音量<input type="range" min="0" max="300" step="5" value="175" data-monitor-volume><output>175%</output></label>`;
  const listen=settings.querySelector('[data-monitor]');
  const micStatus=settings.querySelector('.microphone-status');
  const micOptions=settings.querySelector('.microphone-options');
  function closeTune() {
    settings.hidden=true;
    tune.setAttribute('aria-expanded','false');
  }
  document.addEventListener('click',event=>{
    if(!settings.hidden && !settings.contains(event.target) && !tune.contains(event.target))closeTune();
  },true);
  showMicrophones(micOptions,[],'','正在读取麦克风设备…');
  const monitorHint=document.createElement('small');
  monitorHint.id='monitorHint';
  monitorHint.className='sr-only';
  monitorHint.textContent=monitorHelp;
  settings.append(monitorHint);
  function syncMonitorHint() {
    setNoticeHint(!page.hidden && !settings.hidden && listen.checked ? monitorHelp : '');
  }
  new MutationObserver(()=>{
    if(page.hidden)closeTune();
  }).observe(page,{attributes:true,attributeFilter:['hidden']});
  new MutationObserver(syncMonitorHint).observe(settings,{attributes:true,attributeFilter:['hidden']});
  listen.addEventListener('change',syncMonitorHint);
  tune.addEventListener('click',()=>{
    bar.querySelector('[data-mode="原唱"]').setAttribute('aria-expanded','false');
  });
  bar.append(tune,retry,settings);
  return {tune,retry,settings,micOptions,micStatus,listen,closeTune};
}

export function bindMonitorVolume(settings, onChange, max = 300) {
  const slider = settings.querySelector('[data-monitor-volume]');
  const value = slider.nextElementSibling;
  slider.max = String(max);
  slider.value = localStorage.getItem('sing-monitor-volume') ?? slider.value;
  function update() {
    value.textContent = slider.value + '%';
    slider.setAttribute('aria-valuetext', value.textContent);
  }
  slider.addEventListener('input', () => {
    update();
    onChange();
  });
  slider.addEventListener('change', () => {
    localStorage.setItem('sing-monitor-volume', slider.value);
  });
  update();
  return () => Number(slider.value);
}

export function showMicrophones(list, devices, selected, emptyMessage='未检测到麦克风') {
  const hint=list.parentElement.querySelector('#microphoneHint');
  hint.textContent=devices.find(device=>device.hint)?.hint||'';
  hint.hidden=!hint.textContent;
  if(!devices.length){
    const status=document.createElement('small');
    status.className='microphone-empty';
    status.setAttribute('role','status');
    status.textContent=emptyMessage;
    list.replaceChildren(status);
    return;
  }
  const focusedId=document.activeElement?.dataset.microphoneId;
  const buttons=devices.map(device=>{
    const id=String(device.id);
    const option=document.createElement('button');
    option.type='button';
    option.dataset.microphoneId=id;
    option.setAttribute('aria-pressed',String(id===selected));
    option.textContent=device.label;
    option.onclick=()=>{
      if(!list.disabled && id!==selected){
        list.dispatchEvent(new CustomEvent('microphone-select',{detail:id}));
      }
    };
    return option;
  });
  list.replaceChildren(...buttons);
  buttons.find(option=>option.dataset.microphoneId===focusedId)?.focus({preventScroll:true});
}
