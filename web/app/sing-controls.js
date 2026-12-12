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
    <button type="button" class="microphone-picker" aria-label="麦克风：自动" aria-haspopup="dialog" aria-controls="microphoneDialog"><span>麦克风</span><span class="microphone-device">自动</span></button>`;
  const microphone=settings.querySelector('.microphone-picker');
  const dialog=document.createElement('dialog');
  dialog.id='microphoneDialog';
  dialog.className='microphone-dialog';
  dialog.setAttribute('aria-labelledby','microphoneDialogTitle');
  dialog.innerHTML=`<h2 id="microphoneDialogTitle">麦克风</h2>
    <fieldset class="microphone-options" aria-label="麦克风设备"></fieldset>
    <small class="microphone-status" aria-live="polite" hidden></small>
    <label class="monitor-switch">实时耳返<input type="checkbox" role="switch" aria-label="实时耳返" aria-describedby="monitorHint"></label>
    <button type="button" class="microphone-done">完成</button>`;
  const listen=dialog.querySelector('input');
  const micStatus=dialog.querySelector('.microphone-status');
  const micOptions=dialog.querySelector('fieldset');
  function closeTune() {
    if(dialog.open)dialog.close();
    settings.hidden=true;
    tune.setAttribute('aria-expanded','false');
  }
  document.addEventListener('click',event=>{
    if(!dialog.open && !settings.hidden && !settings.contains(event.target) && !tune.contains(event.target))closeTune();
  },true);
  microphone.onclick=()=>openPhoneDialog(dialog);
  dialog.querySelector('.microphone-done').onclick=()=>dialog.close();
  page.append(dialog);
  showMicrophones(microphone,micOptions,[],'');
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
  return {tune,retry,settings,microphone,micOptions,micStatus,listen,closeTune,showRecordingNotice};
}

export function showMicrophones(button, list, devices, selected) {
  const options = [{id:'',label:'自动'},...devices.map(device=>({id:String(device.id),label:device.label}))];
  const label = options.find(option=>option.id===selected)?.label || '所选麦克风已断开';
  button.value=selected;
  button.querySelector('.microphone-device').textContent=label;
  button.setAttribute('aria-label','麦克风：'+label);
  list.replaceChildren(...options.map(({id,label})=>{
    const option=document.createElement('button');
    option.type='button';
    option.textContent=label;
    option.setAttribute('aria-pressed',String(id===selected));
    option.onclick=()=>{
      if(list.disabled)return;
      if(id===button.value)return;
      button.value=id;
      button.dispatchEvent(new Event('change'));
    };
    return option;
  }));
}
