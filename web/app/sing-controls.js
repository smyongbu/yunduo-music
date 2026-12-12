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
    <label class="monitor-switch" hidden>AI 降噪<input type="checkbox" role="switch" aria-label="AI 降噪" data-deep-filter></label>
    <label class="monitor-switch">实时耳返<input type="checkbox" role="switch" aria-label="实时耳返" aria-describedby="monitorHint"></label>
    <div class="microphone-field"><span>麦克风</span><button type="button" class="microphone-picker" aria-label="麦克风：自动" aria-expanded="false" aria-controls="microphoneOptions"><span>自动</span></button></div>
    <div id="microphoneOptions" class="microphone-options" role="group" aria-label="麦克风选项" hidden></div>
    <small class="microphone-status" aria-live="polite" hidden></small>`;
  const listen=settings.querySelector('.monitor-switch input');
  const microphone=settings.querySelector('.microphone-picker');
  const options=settings.querySelector('.microphone-options');
  function closeMicrophones() {
    options.hidden=true;
    microphone.setAttribute('aria-expanded','false');
  }
  function closeTune() {
    settings.hidden=true;
    tune.setAttribute('aria-expanded','false');
  }
  document.addEventListener('click',event=>{
    if(!settings.hidden && !settings.contains(event.target) && !tune.contains(event.target))closeTune();
  },true);
  microphone.onclick=()=>{
    options.hidden=!options.hidden;
    microphone.setAttribute('aria-expanded',String(!options.hidden));
  };
  settings.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !options.hidden){
      event.stopPropagation();
      closeMicrophones();
      microphone.focus();
    }
  });
  const selectionVisibility=new MutationObserver(()=>{
    if(settings.hidden || microphone.disabled)closeMicrophones();
  });
  selectionVisibility.observe(settings,{attributes:true,attributeFilter:['hidden']});
  selectionVisibility.observe(microphone,{attributes:true,attributeFilter:['disabled']});
  showMicrophones(microphone,[],'');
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
  return {tune,retry,settings,microphone,closeTune,showRecordingNotice};
}

export function showMicrophones(button, devices, selected) {
  const list = button.closest('.microphone-field').nextElementSibling;
  const options = [{id:'',label:'自动'},...devices.map(device=>({id:String(device.id),label:device.label}))];
  const label = options.find(option=>option.id===selected)?.label || '所选麦克风已断开';
  button.value=selected;
  button.firstElementChild.textContent=label;
  button.setAttribute('aria-label','麦克风：'+label);
  list.replaceChildren(...options.map(({id,label})=>{
    const option=document.createElement('button');
    option.type='button';
    option.textContent=label;
    option.setAttribute('aria-pressed',String(id===selected));
    option.onclick=()=>{
      if(button.disabled)return;
      list.hidden=true;
      button.setAttribute('aria-expanded','false');
      button.focus();
      if(id===button.value)return;
      button.value=id;
      button.dispatchEvent(new Event('change'));
    };
    return option;
  }));
}
