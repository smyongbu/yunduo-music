import { drawKaraokeChart, mountKaraokeFeedback, referenceNotes } from './sing-chart.js';
import { vocalEnvelope } from './sing-rhythm.js';
import { bindMonitorVolume, mountStageControls, showMicrophones } from './sing-controls.js';
import { mountVocalComparison, vocalPresets } from './sing-comparison.js';

export function setupNativeFeedback({page, panel, request, perform, notify, setNoticeHint}) {
  const view = mountKaraokeFeedback(panel);
  const canvas = view.querySelector('canvas');
  const singer = view.querySelector('.reference bdi');
  const status = view.querySelector('output');
  const live = view.querySelector('.live-sing');
  const {tune,retry,settings,micOptions,micStatus,listen,closeTune}=mountStageControls(
    page,setNoticeHint,'戴上耳机，可在调音时试听自己的声音'
  );
  let microphonePending=false;
  let microphoneSwitching=false;
  let microphoneSelection='';
  let recording = false;
  let liveActive = false;
  let livePending = false;
  let liveEnabled = true;
  let triedLive = false;
  let previewMonitor = false;
  let liveSongId;
  function showMicrophoneState(data) {
    if(!data)return;
    microphoneSelection=data.selected ? String(data.selected) : '';
    showMicrophones(micOptions,data.devices,microphoneSelection);
  }
  async function refreshMicrophones(action,args) {
    if(microphonePending)return;
    microphonePending=true;
    microphoneSwitching=action==='karaokeSelectMicrophone';
    micOptions.disabled=true;
    if(microphoneSwitching)live.disabled=true;
    try {
      const selection=await perform(action,args);
      if(selection)showMicrophoneState(selection);
    } finally {
      microphonePending=false;
      microphoneSwitching=false;
      micOptions.disabled=recording||livePending;
      live.disabled=recording||livePending;
    }
  }
  micOptions.addEventListener('microphone-select',event=>refreshMicrophones('karaokeSelectMicrophone',{id:Number(event.detail)}));
  const room=settings.querySelector('[data-reverb]');
  let volumeFrame=0;
  const monitorVolume=bindMonitorVolume(settings,()=>{
    if(volumeFrame)return;
    volumeFrame=requestAnimationFrame(()=>{
      volumeFrame=0;
      sendMonitorSettings();
    });
  });
  const denoise=settings.querySelector('[data-deep-filter]');
  denoise.closest('label').hidden=false;
  denoise.checked=localStorage.getItem('sing-monitor-denoise')==='1';
  denoise.onchange=()=>{
    localStorage.setItem('sing-monitor-denoise',denoise.checked?'1':'0');
    sendMonitorSettings();
    if(denoise.checked&&!listen.checked)notify('开启实时耳返后生效，请佩戴耳机');
  };
  const presets=[...settings.querySelectorAll('[data-preset]')];
  const {raw,enhanced,stopButton}=mountVocalComparison(settings);
  const volumePopover=page.querySelector('#volumePopover');
  let takeId = null;
  let auditionId = '';
  let previewBusy = false;
  let previewRevision = 0;
  let tone=localStorage.getItem('sing-tone');
  if(!Object.hasOwn(vocalPresets,tone))tone='natural';
  room.value=localStorage.getItem('sing-reverb')??vocalPresets[tone].room;
  function sendMonitorSettings() {
    for(const preset of presets)preset.setAttribute('aria-pressed',String(preset.dataset.preset===tone));
    room.disabled=tone==='off';
    room.nextElementSibling.textContent=room.value+'%';
    void perform('karaokeMonitor',{
      preset:tone,reverb:Number(room.value)/100,enabled:listen.checked,
      denoise:denoise.checked,volume:monitorVolume()/100
    });
  }
  async function setLiveCapture(start,monitorOnly=false){
    if(livePending)return;
    livePending=true;
    live.disabled=true;
    try {
      const result=await perform(start?'karaokeLiveStart':'karaokeLiveStop',{monitorOnly});
      if(start && result===null && listen.checked)turnOffMonitor();
    } finally {
      livePending=false;
      live.disabled=recording||microphoneSwitching;
      micOptions.disabled=recording||microphonePending;
    }
  }
  live.onclick=()=>{
    liveEnabled=!liveActive;
    if(!liveEnabled){
      if(listen.checked)turnOffMonitor();
      void setLiveCapture(false);
    } else if(!playing){
      void perform('toggle');
    } else {
      triedLive=true;
      void setLiveCapture(true);
    }
  };
  tune.onclick=()=>{
    settings.hidden=!settings.hidden;
    tune.setAttribute('aria-expanded',String(!settings.hidden));
    if(!settings.hidden){
      volumePopover.hidden=true;
      settings.querySelector('[aria-pressed=true]').focus();
      void refreshMicrophones('karaokeMicrophones');
    }
  };
  retry.onclick=()=>perform('karaokeRestart');
  for(const preset of presets)preset.onclick=()=>{
    tone=preset.dataset.preset;
    room.value=vocalPresets[tone].room;
    localStorage.setItem('sing-tone',tone);
    localStorage.setItem('sing-reverb',room.value);
    sendMonitorSettings();
  };
  room.oninput=()=>{
    localStorage.setItem('sing-reverb',room.value);
    sendMonitorSettings();
  };
  function turnOffMonitor(){
    listen.checked=false;
    previewMonitor=false;
    setNoticeHint('');
    sendMonitorSettings();
  }
  listen.onchange=()=>{
    sendMonitorSettings();
    previewMonitor=listen.checked && !playing && !recording;
    if(listen.checked && !recording){
      liveEnabled=true;
      triedLive=false;
    }
    syncLiveCapture();
  };
  new MutationObserver(()=>{
    if(settings.hidden && previewMonitor){
      previewMonitor=false;
      syncLiveCapture();
    }
  }).observe(settings,{attributes:true,attributeFilter:['hidden']});

  function renderComparison(audition = {}) {
    auditionId = audition.id || '';
    const mode = auditionId && auditionId === takeId ? audition.mode : '';
    raw.disabled = enhanced.disabled = !takeId || previewBusy;
    raw.setAttribute('aria-pressed',String(mode==='raw'));
    enhanced.setAttribute('aria-pressed',String(mode==='enhanced'));
    stopButton.disabled = !mode;
  }
  async function audition(mode) {
    if(!takeId || previewBusy)return;
    const revision=++previewRevision;
    previewBusy=true;
    raw.disabled=enhanced.disabled=true;
    const result=await perform('karaokePreview',{id:takeId,mode});
    if(result?.id && (revision!==previewRevision || page.hidden)) {
      await perform('karaokePreviewStop');
      previewBusy=false;
      renderComparison();
      return;
    }
    previewBusy=false;
    renderComparison(result || {});
  }
  async function stopPreview() {
    previewRevision++;
    if(auditionId && await perform('karaokePreviewStop') !== null)renderComparison();
  }
  raw.onclick=()=>audition('raw');
  enhanced.onclick=()=>audition('enhanced');
  stopButton.onclick=stopPreview;
  renderComparison();

  let position = 0;
  let receivedAt = 0;
  let speed = 1;
  let duration = 0;
  let playing = false;
  let renderFrame = 0;
  let revision;
  let pitchStyle = localStorage.getItem('karaoke-pitch-style') || 'bars';
  let reference = null, notes = [], rhythm = [], voice = [];
  sendMonitorSettings();
  function draw(at = performance.now()) {
    if (page.hidden || view.hidden) return;
    const elapsed = playing ? Math.min(.65,Math.max(0,(at-receivedAt)/1000))*speed : 0;
    const clock = Math.min(duration || Infinity, position+elapsed);
    drawKaraokeChart(canvas, {
      pos: clock, reference, notes, rhythm, voice, pitchStyle,
      activePitch: playing && activePitch,
    });
  }
  let activePitch = 0;
  function animate(at = performance.now()) {
    cancelAnimationFrame(renderFrame);
    draw(at);
    if (playing && !page.hidden && !view.hidden) renderFrame=requestAnimationFrame(animate);
  }
  function syncLiveCapture(){
    if(view.hidden || page.hidden || document.hidden || (!playing && !previewMonitor)){
      if(!livePending && (liveActive || triedLive)){
        triedLive=false;
        void setLiveCapture(false);
      }
      return;
    }
    if(liveEnabled && !triedLive && !liveActive && !livePending && !recording && !microphoneSwitching){
      triedLive=true;
      void setLiveCapture(true,previewMonitor);
    }
  }
  new ResizeObserver(()=>draw()).observe(canvas);
  new MutationObserver(()=>{
    if(page.hidden)void stopPreview();
    syncLiveCapture();
    animate();
  }).observe(page,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',syncLiveCapture);

  async function loadAnalysis(nextRevision) {
    revision = nextRevision;
    reference = null;
    notes = [];
    rhythm = [];
    try {
      const data = await request('karaokeAnalysis', {revision:nextRevision});
      if (revision !== nextRevision) return;
      const hop=data.hop;
      const samples = Array(Math.ceil(data.rms.length*.05/hop)).fill(0);
      for(const [time,hz] of data.pitches)samples[Math.round(time/hop)]=hz;
      reference = data.pitches.length ? {hop,samples} : null;
      notes = reference ? referenceNotes(reference.samples,reference.hop) : [];
      rhythm = vocalEnvelope(data.rms,.05,reference);
      draw();
    } catch {
      // 新曲或准备阶段更新时，下一次原生状态会带来新的版本。
    }
  }

  function update(data, playPosition) {
    const session = data.karaoke || {};
    const liveData = data.karaokeLive || {};
    const active = Boolean(data.song?.sourceSongId) && !data.song?.recordingId;
    if(liveSongId!==data.song?.id){
      liveSongId=data.song?.id;
      triedLive=false;
      previewMonitor=false;
    }
    view.hidden = tune.hidden = retry.hidden = !active;
    panel.hidden = true;
    const sameSong=String(session.songId)===String(data.song?.sourceSongId);
    takeId=active && sameSong && session.status==='complete' ? session.id : null;
    renderComparison(data.karaokePreview);
    recording = ['starting','recording'].includes(session.status);
    liveActive=String(data.song?.id)===liveData.songId;
    playing=Boolean(data.playing);
    if(playing || recording)previewMonitor=false;
    if(recording)triedLive=false;
    if(session.monitorError && listen.checked){
      turnOffMonitor();
      notify('耳返输出失败，请检查耳机后重新开启');
    }
    syncLiveCapture();
    if (!active) {closeTune();cancelAnimationFrame(renderFrame);return}
    live.setAttribute('aria-pressed',String(liveActive));
    live.disabled=recording||livePending||microphoneSwitching;
    micOptions.disabled=recording||livePending||microphonePending;
    const routeLimit=Number(session.monitorVolumeLimit);
    const limited=routeLimit>0&&monitorVolume()>routeLimit;
    const route=listen.checked && session.monitorRoute
      ? '耳返输出 · '+session.monitorRoute+(limited?'（音量上限 '+routeLimit+'%）':'')
      : session.activeMicrophone ? '正在使用：'+session.activeMicrophone : '';
    micStatus.hidden=!route;
    if(micStatus.textContent!==route)micStatus.textContent=route;
    retry.disabled = recording;
    position = playPosition;
    duration = Number(data.duration)||0;
    speed = Number(data.speed)||1;
    receivedAt = performance.now();
    activePitch = liveActive ? Number(liveData.pitchHz)||0 : sameSong && recording ? Number(session.pitchHz)||0 : 0;
    voice = [];
    if(liveActive)for (const [time, hz, level] of liveData.frames || []) voice[Math.round(time / .05)] = [hz,level];
    else if(sameSong)for (const [time, hz, level] of session.pitches || []) voice[Math.round(time / .05)] = [hz,level];
    singer.textContent = data.song.artist && data.song.artist !== '<unknown>' ? data.song.artist : '原唱';
    const score = sameSong ? session.noteScore : null;
    const message = previewMonitor && liveActive ? '耳返试听中' : liveActive ? '实时跟唱中' : session.referenceStatus || (score?.visited
      ? '已唱音准 '+Math.round(score.hits*100/score.visited)+'%'
      : recording ? '跟唱中' : session.referenceEngine==='本地备用音高' ? session.referenceEngine : '等待跟唱');
    if (status.textContent !== message) status.textContent = message;
    if (session.analysisRevision !== revision) void loadAnalysis(session.analysisRevision);
    animate();
  }

  return {update,setPitchStyle(value){pitchStyle=value;draw()}};
}
