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
    <label class="microphone-field">麦克风<select aria-label="麦克风"><option value="">自动</option></select></label>
    <small class="microphone-status" aria-live="polite" hidden></small>`;
  const listen=settings.querySelector('.monitor-switch input');
  const monitorHint=document.createElement('small');
  monitorHint.id='monitorHint';
  monitorHint.className='monitor-hint';
  monitorHint.hidden=true;
  monitorHint.textContent='戴上耳机，录音时可听到处理后的人声';
  const notices=document.createElement('div');
  notices.className='stage-notices';
  const recordingNotice=document.createElement('small');
  recordingNotice.setAttribute('role','status');
  notices.append(monitorHint,recordingNotice);
  const noticeAnchor=document.createElement('div');
  noticeAnchor.className='stage-notice-anchor';
  noticeAnchor.append(notices);
  page.querySelector('.lyrics').before(noticeAnchor);
  let noticeTimer;
  function showRecordingNotice(message) {
    clearTimeout(noticeTimer);
    recordingNotice.textContent=message;
    noticeTimer=setTimeout(()=>{recordingNotice.textContent='';},3500);
  }
  new MutationObserver(()=>{
    if(page.hidden){clearTimeout(noticeTimer);recordingNotice.textContent='';}
  }).observe(page,{attributes:true,attributeFilter:['hidden']});
  listen.addEventListener('change',()=>{monitorHint.hidden=!listen.checked;});
  tune.addEventListener('click',()=>{
    bar.querySelector('[data-mode="原唱"]').setAttribute('aria-expanded','false');
  });
  bar.append(tune,retry,settings);
  return {tune,retry,settings,showRecordingNotice};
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
