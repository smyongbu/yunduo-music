import { bindMonitorVolume, mountStageControls, showMicrophones } from './sing-controls.js';
import { setupComparison, vocalPresets } from './sing-comparison.js';
import { measure, PitchDetector, scoreNotes, step } from './sing-analysis.js';
import { vocalEnvelope } from './sing-rhythm.js';

import { drawKaraokeChart, mountKaraokeFeedback, referenceNotes } from './sing-chart.js';

export function setup({audio, page, panel, showStageScore, setRecordingControl, lyrics, offset, notify, setNoticeHint, songInfo}) {
  const view=mountKaraokeFeedback(panel);
  const {tune,retry,settings,micOptions,micStatus,listen,closeTune}=mountStageControls(page,setNoticeHint);
  let microphoneId='';
  const simulatedMicrophones=[
    {id:'phone',label:'手机麦克风',hint:'模拟设备'}
  ];
  const simulatesRecording=()=>document.getElementById('previewRecordTest')?.getAttribute('aria-pressed')==='true';
  let enumeration=0;
  async function refreshMicrophones(requestAccess=false) {
    const revision=++enumeration;
    if(simulatesRecording()){
      showMicrophones(micOptions,simulatedMicrophones,simulatedMicrophones[0].id);
      return;
    }
    try {
      let devices=await navigator.mediaDevices.enumerateDevices();
      if(requestAccess && !devices.some(d=>d.kind==='audioinput' && d.label)){
        const probe=await navigator.mediaDevices.getUserMedia({audio:true});
        try {
          devices=await navigator.mediaDevices.enumerateDevices();
        } finally {
          probe.getTracks().forEach(track=>track.stop());
        }
      }
      if(revision!==enumeration)return;
      const inputs=devices.filter(d=>d.kind==='audioinput'&&d.deviceId&&!['default','communications'].includes(d.deviceId));
      showMicrophones(micOptions,inputs.map((d,i)=>({id:d.deviceId,label:d.label||'麦克风 '+(i+1)})),microphoneId);
    } catch(error) {
      if(revision!==enumeration)return;
      showMicrophones(micOptions,[],microphoneId,error.name==='NotAllowedError'?'请允许麦克风权限以查看设备':'未能读取麦克风设备');
    }
  }
  micOptions.addEventListener('microphone-select',event=>{
    if(simulatesRecording())return;
    microphoneId=event.detail;
    void refreshMicrophones();
  });
  navigator.mediaDevices?.addEventListener('devicechange',()=>{if(!settings.hidden)void refreshMicrophones();});
  tune.onclick=()=>{
    settings.hidden=!settings.hidden;
    tune.setAttribute('aria-expanded',String(!settings.hidden));
    if(!settings.hidden){page.querySelector('#volumePopover').hidden=true;settings.querySelector('[aria-pressed=true]').focus();void refreshMicrophones(true);}
  };
  retry.onclick=()=>{audio.currentTime=0;attempts.clear();showStageScore(null);status.textContent=stream?'跟唱中':'等待跟唱';audio.play().catch(()=>notify('无法播放伴奏'));};
  const canvas = view.querySelector('canvas');
  const status = view.querySelector('output');
  const live = view.querySelector('.live-sing');
  const referenceName = view.querySelector('.voice-key.reference bdi');
  function setReferenceArtist(artist) {
    const name = artist?.trim();
    const label = name && name !== '未知歌手' ? name : '原唱';
    if (referenceName.textContent !== label) referenceName.textContent = label;
  }
  const presets=settings.querySelectorAll('[data-preset]');
  const room=settings.querySelector('[data-reverb]');
  const monitorVolume=bindMonitorVolume(settings,updateEffects,200);
  const savedTone=localStorage.getItem('sing-tone');
  let tone=Object.hasOwn(vocalPresets,savedTone)?savedTone:'natural';
  room.value=localStorage.getItem('sing-reverb') ?? vocalPresets[tone].room;
  const comparison=setupComparison(settings,audio,notify,()=>({tone,reverb:Number(room.value)/100}));
  let monitor, warmth, clarity, compressor, wet;
  function updateEffects(){
    for(const preset of presets)preset.setAttribute('aria-pressed',String(preset.dataset.preset===tone));
    room.disabled=tone==='off';
    room.nextElementSibling.textContent=room.value+'%';
    if(!monitor)return;
    const now=context.currentTime;
    const preset=vocalPresets[tone];
    warmth.gain.setTargetAtTime(preset.low,now,.025);
    clarity.gain.setTargetAtTime(preset.high,now,.025);
    compressor.threshold.setTargetAtTime(preset.threshold,now,.025);
    compressor.ratio.setTargetAtTime(preset.ratio,now,.025);
    wet.gain.setTargetAtTime(Number(room.value)/100*.65,now,.025);
    monitor.gain.setTargetAtTime(listen.checked ? monitorVolume()/100 : 0,now,.018);
  }
  for(const preset of presets)preset.onclick=()=>{
    tone=preset.dataset.preset;
    room.value=vocalPresets[tone].room;
    localStorage.setItem('sing-tone',tone);
    localStorage.setItem('sing-reverb',room.value);
    updateEffects();
    comparison.refresh();
  };
  room.oninput=()=>{localStorage.setItem('sing-reverb',room.value);updateEffects();};
  listen.onchange=()=>{
    updateEffects();
    if(!listen.checked)return;
    if(simulatesRecording()){
      notify('关闭模拟录音后可使用真实麦克风试听耳返');
    }else if(!stream && !starting && !audio.paused){
      liveEnabled=true;
      triedLive=false;
      syncLiveCapture();
    }
  };
  updateEffects();
  let url = '', generation = 0, take = 0, ref = [], voice = [], frame = 0;
  let reference = null;
  let notes = [];
  let rhythm = [];
  let pitchStyle = 'bars';
  function setPitchStyle(value){
    pitchStyle=['bars','curve','dots'].includes(value)?value:'bars';
    draw();
  }
  let stream, context, controller, starting = false, recording = false, last = -1, line = -1;
  const denoiseSwitch=settings.querySelector('[data-deep-filter]');
  denoiseSwitch.closest('label').hidden=false;
  denoiseSwitch.checked=localStorage.getItem('sing-deep-filter')==='1';
  let updateDenoise;
  let disposeDenoise;
  denoiseSwitch.onchange=()=>{
    localStorage.setItem('sing-deep-filter',denoiseSwitch.checked?'1':'0');
    void updateDenoise?.();
  };
  let liveEnabled = true, triedLive = false;
  const cache = new Map();
  const attempts = new Map();
  let cues = [];
  function showScore(final=false) {
    const result=scoreNotes(ref,attempts,cues);
    showStageScore(result?.score);
    status.textContent=result
      ? (final?'已唱音准 ':'跟唱中 · 已唱音准 ')+Math.round(100*result.hits/result.visited)+'%'
      : final?'本次还没有可评分的音符':'跟唱中';
  }
  let simulation=null;
  let simulationStartedAt=0;
  function endSimulation(){
    if(simulation===null)return;
    clearInterval(simulation);simulation=null;
    micOptions.disabled=false;
    live.disabled=false;
    setRecordingControl('idle');
    status.textContent='等待跟唱';
  }
  document.addEventListener('change',event=>{
    if(event.target.id==='previewRecordTest'){
      endSimulation();
      if(!settings.hidden)void refreshMicrophones();
      notify(simulatesRecording()?'模拟录音已开启，实时跟唱仍可使用麦克风':'模拟已关闭，录音将使用麦克风');
      triedLive=false;
      syncLiveCapture();
    }
  });
  function stop(savePreview=false) {
    endSimulation();
    const test=document.getElementById('previewRecordTest');
    if(test)test.disabled=false;
    comparison.finish(savePreview);
    if(savePreview) audio.pause();
    if (stream) showScore(true);
    take++;
    starting = false;
    recording = false;
    live.disabled = false;
    live.setAttribute('aria-pressed','false');
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    micOptions.disabled=false;
    micStatus.hidden=true;
    updateDenoise=null;
    disposeDenoise?.();
    disposeDenoise=null;
    context?.close().catch(() => {});
    monitor=null;
    context = null;
    setRecordingControl('idle');
  }
  function source(next) {
    comparison.clear();
    stop();
    triedLive=false;
    voice=[]; line=-1; attempts.clear(); showStageScore(null);
    if (next === url && (reference || controller)) {
      if (reference) status.textContent = '等待跟唱';
      draw();
      syncLiveCapture();
      return;
    }
    url = next;
    view.hidden = !url;
    tune.hidden=retry.hidden=!url;
    closeTune();
    loadReference();
    syncLiveCapture();
  }
  async function loadReference() {
    const id = ++generation;
    controller?.abort();
    controller = null;
    reference = null; ref = []; notes = []; rhythm = [];
    if (!url) return;
    const key = url + '/pitch/rmvpe.json';
    status.textContent = '正在准备 RMVPE 音准线';
    draw();
    controller = new AbortController();
    const signal = controller.signal;
    try {
      let data = cache.get(key);
      while (!data) {
        const response = await fetch(key, {signal, headers:{'X-Karaoke-Pitch':'1'}});
        if (response.status === 202) {
          await new Promise(resolve => setTimeout(resolve, 1500));
          if (id !== generation) return;
          continue;
        }
        if (!response.ok) throw Error();
        data = await response.json();
        if (id !== generation) return;
        if (data.model !== 'rmvpe' || !(data.hop > 0) || !data.samples?.length || !data.rms?.length) throw Error();
        cache.set(key, data);
        if (cache.size > 6) cache.delete(cache.keys().next().value);
      }
      reference = data;
      rhythm = vocalEnvelope(data.rms, step, data);
      notes = referenceNotes(data.samples, data.hop);
      ref = data.rms.map((level,i) => [data.samples[Math.round(i*step/data.hop)] || 0,level]);
      if(!stream)status.textContent = '等待跟唱';
      draw();
    } catch {
      if (generation === id && !stream) status.textContent = 'RMVPE 音准线加载失败';
    } finally {
      if (generation === id) controller = null;
    }
  }
  function draw() {
    if (view.hidden || page.hidden) return;
    drawKaraokeChart(canvas, {pos:audio.currentTime, reference, notes, rhythm, voice,
      pitchStyle, activePitch:stream&&!audio.paused&&voice[last]?.[0]});
  }
  async function toggle(saveRecording = true) {
    if (starting || stream) {
      const replaceLive = saveRecording && !recording;
      stop(Boolean(stream && !starting && recording));
      if (!replaceLive) return;
    }
    const test=document.getElementById('previewRecordTest');
    if(simulation!==null){
      const tooShort=performance.now()-simulationStartedAt<3000;
      endSimulation();
      notify(tooShort?'模拟录音不足 3 秒':'模拟录音结束，未保存音频');
      triedLive=false;
      syncLiveCapture();
      return;
    }
    if(saveRecording && simulatesRecording()){
      closeTune();
      micOptions.disabled=true;
      live.disabled=true;
      setRecordingControl('recording');
      const button=page.querySelector('#recordButton');
      simulationStartedAt=performance.now();
      button.setAttribute('aria-label','结束模拟录音');
      const tick=()=>{
        const seconds=Math.floor((performance.now()-simulationStartedAt)/1000);
        const time=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
        setRecordingControl('recording',seconds);
        status.textContent='模拟录音 '+time;
      };
      tick();simulation=setInterval(tick,500);
      notify('模拟录音中，不采集声音');
      return;
    }
    if(!url || (saveRecording && !ref.length)){
      if(url && !controller)loadReference();
      notify(url?'原唱旋律尚未就绪':'请选择已分离原唱人声的歌曲');
      return;
    }
    const id=++take;
    attempts.clear();
    if(test)test.disabled=true;
    recording=saveRecording;
    starting=true;micOptions.disabled=true;showStageScore(null);
    live.disabled=saveRecording;
    live.setAttribute('aria-pressed',String(!saveRecording));
    if(saveRecording)setRecordingControl('starting');
    try {
      const audioOptions={echoCancellation:true,noiseSuppression:!denoiseSwitch.checked,autoGainControl:false};
      if(microphoneId)audioOptions.deviceId={exact:microphoneId};
      const mic=await navigator.mediaDevices.getUserMedia({audio:audioOptions});
      if(id!==take){mic.getTracks().forEach(t=>t.stop());return;}
      stream=mic; context=new AudioContext({sampleRate:48000});
      const label=mic.getAudioTracks()[0].label;
      micStatus.textContent=label?'正在使用：'+label:'';
      micStatus.hidden=!label;
      void refreshMicrophones();
      const analyser=context.createAnalyser(); analyser.fftSize=2048;
      const source=context.createMediaStreamSource(mic);
      source.connect(analyser);
      warmth=context.createBiquadFilter();warmth.type='lowshelf';warmth.frequency.value=300;
      clarity=context.createBiquadFilter();clarity.type='highshelf';clarity.frequency.value=3000;
      const reverb=context.createConvolver();
      const impulse=context.createBuffer(2,Math.round(context.sampleRate*1.25),context.sampleRate);
      for(let ch=0;ch<2;ch++){
        const channel=impulse.getChannelData(ch);
        for(let i=0;i<channel.length;i++)channel[i]=(Math.random()*2-1)*Math.pow(1-i/channel.length,3);
      }
      reverb.buffer=impulse;
      wet=context.createGain();monitor=context.createGain();monitor.gain.value=0;
      compressor=context.createDynamicsCompressor();
      compressor.knee.value=16; compressor.attack.value=.012; compressor.release.value=.16;
      source.connect(warmth).connect(clarity).connect(compressor).connect(monitor);
      let filter, request=0;
      const captureContext=context;
      const bypass=()=>{
        if(!filter)return;
        source.disconnect(filter.node);
        filter.dispose();
        filter=null;
        source.connect(warmth);
      };
      disposeDenoise=()=>{
        request++;
        bypass();
      };
      updateDenoise=async()=>{
        const ticket=++request;
        if(!denoiseSwitch.checked){bypass();return;}
        if(filter)return;
        try {
          const {createDeepFilterNetAudioWorklet}=await import('/dev-local/deep-filter/deepfilternet.js');
          if(id!==take || ticket!==request)return;
          const candidate=await createDeepFilterNetAudioWorklet(captureContext,{
            speechAttenuationDb:15,pauseAttenuationDb:15
          });
          try {
            await candidate.ready;
          } catch(error) {
            candidate.dispose();
            throw error;
          }
          if(id!==take || ticket!==request){candidate.dispose();return;}
          filter=candidate;
          source.disconnect(warmth);
          source.connect(filter.node).connect(warmth);
          filter.node.addEventListener('processorerror',()=>{
            if(filter!==candidate)return;
            bypass();
            denoiseSwitch.checked=false;
            localStorage.setItem('sing-deep-filter','0');
            notify('AI 降噪中断，已恢复原声耳返');
          });
        } catch {
          if(id!==take || ticket!==request)return;
          denoiseSwitch.checked=false;
          localStorage.setItem('sing-deep-filter','0');
          notify('AI 降噪加载失败，继续使用原声耳返');
        }
      };
      compressor.connect(reverb).connect(wet).connect(monitor);
      const limiter=context.createWaveShaper();
      const curve=Float32Array.from({length:1025},(_,i)=>{
        const sample=(i-512)/512;
        const excess=Math.abs(sample)-.6;
        return excess<=0?sample:Math.sign(sample)*(.6+.28*excess/(.28+excess));
      });
      limiter.curve=curve;
      monitor.connect(limiter).connect(context.destination);
      updateEffects();
      await context.resume();if(id!==take)return;
      void updateDenoise();
      await audio.play();if(id!==take)return;
      const capturedLyrics = saveRecording ? structuredClone(lyrics()) : null;
      const capturedLyricOffset = offset();
      cues=(capturedLyrics ?? lyrics()).map(row=>Math.round((Number(row.time)+capturedLyricOffset)/step))
        .filter(Number.isFinite).sort((a,b)=>a-b);
      const timing = saveRecording ? comparison.start(mic, {
        ...songInfo(),title:page.querySelector('#singTitle').textContent,referenceUrl:url,
        sourceLyrics:capturedLyrics,sourceLyricOffset:capturedLyricOffset
      }) : null;
      if (saveRecording && !timing) { stop(); return; }
      const samples=new Float32Array(analyser.fftSize), detector=PitchDetector.forFloat32Array(samples.length);
      starting=false;
      if(saveRecording)setRecordingControl('recording',0);
      status.textContent='跟唱中';
      voice=[]; last=-1; line=-1;
      function tick(){
        if(id!==take)return;
        if(timing)setRecordingControl('recording',(audio.currentTime-timing.position)/timing.rate);
        if(!audio.paused && !audio.seeking && audio.readyState>=3){
          const t=audio.currentTime-samples.length/(2*context.sampleRate)*audio.playbackRate;
          const i=Math.round(t/step);
          if(i>=0 && i!==last){
            analyser.getFloatTimeDomainData(samples);
            voice[i]=measure(samples,detector,context.sampleRate);
            if(last>=0&&i>last&&i<=last+4){
              for(let j=last+1;j<i;j++)if(!attempts.has(j))attempts.set(j,0);
            }
            if(!attempts.has(i))attempts.set(i,voice[i][0]);
            const lyricOffset=timing ? capturedLyricOffset : offset();
            const idx=(capturedLyrics ?? lyrics()).findLastIndex(row=>Number(row.time)+lyricOffset<=t);
            if(idx!==line||i%20===0){line=idx;showScore();}
            last=i;
          }
        }
        frame=requestAnimationFrame(tick);
      }
      mic.getAudioTracks()[0].onended=()=>{if(id===take){stop();status.textContent='麦克风已断开';}};
      tick();
    }catch(error){if(id===take){stop();status.textContent='等待跟唱';notify(error.name==='NotAllowedError'?'需要允许麦克风才能跟唱':microphoneId&&['NotFoundError','OverconstrainedError'].includes(error.name)?'所选麦克风不可用，请重新选择':'无法开始跟唱，请检查麦克风和播放设备');}}
  }
  function resetRecording(message) {
    if (!recording || starting) return;
    stop();
    status.textContent='等待跟唱';
    notify(message);
  }
  audio.addEventListener('seeking',()=>{
    resetRecording('跳转后本段录音已重置');
    if(stream){voice=[];line=-1;last=-1;}
  });
  audio.addEventListener('ratechange',()=>resetRecording('变速后本段录音已重置'));
  function syncLiveCapture(){
    const eligible=url && !page.hidden && !document.hidden && !audio.paused && !audio.ended;
    if(!eligible){
      triedLive=false;
      if(!recording && (starting || stream))stop();
      return;
    }
    if(!liveEnabled || triedLive || recording || starting || stream || simulation!==null)return;
    triedLive=true;
    void toggle(false);
  }
  live.onclick=()=>{
    if ((starting || stream) && !recording) {
      liveEnabled=false;
      stop();
      status.textContent='等待跟唱';
      return;
    }
    liveEnabled=true;
    triedLive=false;
    if (audio.paused) {
      void audio.play().then(syncLiveCapture,()=>notify('无法播放伴奏，请重试'));
    } else {
      syncLiveCapture();
    }
  };
  audio.addEventListener('playing',syncLiveCapture);
  audio.addEventListener('pause',syncLiveCapture);
  function finishAtEnd() {
    if (!recording || !stream || starting) return false;
    stop(true);
    return true;
  }
  audio.addEventListener('ended',()=>{if(stream)stop();});
  let renderFrame = 0;
  function renderTimeline() {
    cancelAnimationFrame(renderFrame);
    draw();
    if(!audio.paused && !audio.ended && !page.hidden && !view.hidden)
      renderFrame=requestAnimationFrame(renderTimeline);
  }
  for(const event of ['playing','pause','seeked','ended'])
    audio.addEventListener(event,renderTimeline);
  new ResizeObserver(renderTimeline).observe(canvas);
  window.addEventListener('pagehide',()=>cancelAnimationFrame(renderFrame));
  new MutationObserver(()=>{if(page.hidden){comparison.clear();stop();}syncLiveCapture();renderTimeline();}).observe(page,{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',()=>{comparison.clear();stop();});
  document.addEventListener('visibilitychange',syncLiveCapture);
  stop();
  setPitchStyle(localStorage.getItem('karaoke-pitch-style'));
  return {source,toggle:()=>toggle(),setPitchStyle,setReferenceArtist,finishAtEnd};
}
