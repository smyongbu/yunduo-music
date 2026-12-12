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
    <div class="microphone-section">
      <div class="microphone-header">
        <h3 id="microphoneHeading">麦克风</h3>
        <small id="microphoneHint" hidden></small>
      </div>
      <fieldset class="microphone-options" aria-labelledby="microphoneHeading" aria-describedby="microphoneHint"></fieldset>
      <small class="microphone-status" aria-live="polite" hidden></small>
    </div>
    <label class="monitor-switch" hidden>AI 降噪<input type="checkbox" role="switch" aria-label="AI 降噪" data-deep-filter></label>
    <label class="monitor-switch">实时耳返<input type="checkbox" role="switch" aria-label="实时耳返" aria-describedby="monitorHint" data-monitor></label>`;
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
    if(page.hidden){
      closeTune();
      clearTimeout(noticeTimer);
      recordingNotice.textContent='';
    }
  }).observe(page,{attributes:true,attributeFilter:['hidden']});
  listen.addEventListener('change',()=>{monitorHint.hidden=!listen.checked;});
  tune.addEventListener('click',()=>{
    bar.querySelector('[data-mode="原唱"]').setAttribute('aria-expanded','false');
  });
  bar.append(tune,retry,settings);
  return {tune,retry,settings,micOptions,micStatus,listen,closeTune,showRecordingNotice};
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
