import { setupComparison, vocalPresets } from './sing-comparison.js';
import { measure, PitchDetector, scoreNotes, step } from './sing-analysis.js';
import { vocalEnvelope } from './sing-rhythm.js';

function referenceNotes(samples, hop) {
  const pitches = samples.map(hz => hz > 0 ? Math.round(69 + 12 * Math.log2(hz / 440)) : null);
  const notes = [];
  for (let frame = 0; frame < pitches.length; frame++) {
    let note = pitches[frame];
    if (note === null) continue;
    // 平滑连续有声帧中的短抖动，保留停顿。
    if (pitches[frame - 1] != null && pitches[frame + 1] != null) {
      note = [pitches[frame - 1], note, pitches[frame + 1]].sort((a, b) => a - b)[1];
    }
    const previous = notes.at(-1);
    if (previous?.note === note && previous.end === frame) {
      previous.end = frame + 1;
    } else {
      notes.push({note, start: frame, end: frame + 1});
    }
  }
  return notes.map(({note, start, end}) => ({
    hz: 440 * 2 ** ((note - 69) / 12), start: start * hop, end: end * hop,
  }));
}

export function setup({audio, page, panel, showStageScore, setRecordingControl, lyrics, offset, notify, songInfo}) {
  const view = document.createElement('section');
  view.className = 'sing-feedback';
  view.hidden = true;
  view.innerHTML = `<header><span class="voice-key">本人<i></i></span><span class="voice-key reference"><bdi>原唱</bdi><i></i></span><output aria-live="polite"></output></header>
    <div class="score-lanes"><canvas aria-label="上方为音准对照，下方为原唱人声强弱波形"></canvas><span>音准</span><span>节奏</span></div>`;
  panel.after(view);
  const bar=page.querySelector('.playback-bar');
  const tune=document.createElement('button'), retry=document.createElement('button');
  tune.className='stage-tool tune'; tune.textContent='调音'; tune.setAttribute('aria-expanded','false');
  retry.className='stage-tool retry'; retry.textContent='重唱';
  const settings=document.createElement('section');
  settings.className='latency-popover'; settings.hidden=true;
  settings.innerHTML=`<div class="vocal-presets" role="group" aria-label="人声美化预设">${Object.entries(vocalPresets).map(([id,preset])=>
      `<button type="button" data-preset="${id}" aria-pressed="false">${preset.name}</button>`
    ).join('')}</div>
    <label>混响<input type="range" min="0" max="100" value="0" aria-label="混响强度"><output>0%</output></label>
    <label class="monitor-switch">实时耳返<input type="checkbox" role="switch" aria-label="实时耳返"></label>`;
  bar.append(tune,retry,settings);
  tune.onclick=()=>{
    settings.hidden=!settings.hidden;
    tune.setAttribute('aria-expanded',String(!settings.hidden));
    if(!settings.hidden){page.querySelector('#volumePopover').hidden=true;settings.querySelector('[aria-pressed=true]').focus();}
  };
  page.querySelector('[data-mode="原唱"]').addEventListener('click',()=>{
    settings.hidden=true;tune.setAttribute('aria-expanded','false');
  });
  retry.onclick=()=>{audio.currentTime=0;attempts.clear();showStageScore(null);status.textContent=stream?'跟唱中':'等待跟唱';audio.play().catch(()=>notify('无法播放伴奏'));};
  const canvas = view.querySelector('canvas'), ctx = canvas.getContext('2d');
  const status = view.querySelector('output');
  const referenceName = view.querySelector('.voice-key.reference bdi');
  function setReferenceArtist(artist) {
    const name = artist?.trim();
    const label = name && name !== '未知歌手' ? name : '原唱';
    if (referenceName.textContent !== label) referenceName.textContent = label;
  }
  const presets=settings.querySelectorAll('[data-preset]');
  const room=settings.querySelector('[type=range]'), listen=settings.querySelector('[type=checkbox]');
  const savedTone=localStorage.getItem('sing-tone');
  let tone=Object.hasOwn(vocalPresets,savedTone)?savedTone:'natural';
  room.value=localStorage.getItem('sing-reverb') ?? vocalPresets[tone].room;
  const comparison=setupComparison(settings,audio,notify,()=>({tone,reverb:Number(room.value)/100}));
  let monitor, warmth, clarity, compressor, wet, delayMs=0;
  function updateEffects(){
    for(const preset of presets)preset.setAttribute('aria-pressed',String(preset.dataset.preset===tone));
    settings.querySelector('output').textContent=room.value+'%';
    if(!monitor)return;
    const now=context.currentTime;
    const preset=vocalPresets[tone];
    warmth.gain.setTargetAtTime(preset.low,now,.025);
    clarity.gain.setTargetAtTime(preset.high,now,.025);
    compressor.threshold.setTargetAtTime(preset.threshold,now,.025);
    compressor.ratio.setTargetAtTime(preset.ratio,now,.025);
    wet.gain.setTargetAtTime(Number(room.value)/100*.65,now,.025);
    monitor.gain.setTargetAtTime(listen.checked ? .65 : 0,now,.025);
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
  listen.onchange=()=>{updateEffects();if(listen.checked && !stream)notify('戴上耳机，开始跟唱后可听到处理后的人声');};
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
  let stream, context, controller, starting = false, last = -1, line = -1;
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
  function stop(savePreview=false) {
    comparison.finish(savePreview);
    if(savePreview){
      audio.pause();
      settings.hidden=false;
      tune.setAttribute('aria-expanded','true');
    }
    if (stream) showScore(true);
    take++;
    starting = false;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    context?.close().catch(() => {});
    monitor=null;
    context = null;
    setRecordingControl('idle');
  }
  function source(next) {
    comparison.clear();
    stop();
    voice=[]; line=-1; attempts.clear(); showStageScore(null);
    if (next === url && (reference || controller)) {
      if (reference) status.textContent = '等待跟唱';
      draw();
      return;
    }
    url = next;
    view.hidden = !url;
    page.classList.toggle('scoring-stage',Boolean(url));
    settings.hidden=true;
    tune.setAttribute('aria-expanded','false');
    loadReference();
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
      status.textContent = '等待跟唱';
      draw();
    } catch {
      if (generation === id) status.textContent = 'RMVPE 音准线加载失败';
    } finally {
      if (generation === id) controller = null;
    }
  }
  function draw() {
    if (view.hidden || page.hidden) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, scale = devicePixelRatio;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w*scale) || canvas.height !== Math.round(h*scale)) {
      canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
    }
    ctx.setTransform(scale,0,0,scale,0,0); ctx.clearRect(0,0,w,h);
    const pos = audio.currentTime;
    const playheadX = w / 2;
    const left = pos - 3;
    const start = Math.max(0, Math.floor(left / step));
    const end = Math.ceil((left + 6) / step);
    const x = i => w * (i * step - left) / 6;
    const y = hz => Math.max(5, Math.min(h*.70, h*.38 - Math.log2(hz/240)*h*.19));
    function stroke(frames,color,track) {
      ctx.strokeStyle=color; ctx.lineWidth=2; ctx.beginPath();
      const raw=pitchStyle==='curve'||pitchStyle==='dots';
      if (track&&!raw) {
        ctx.fillStyle = color;
        for (const note of notes) {
          if (note.end <= left) continue;
          if (note.start >= left + 6) break;
          const from = Math.max(0, w * (note.start - left) / 6);
          const to = Math.min(w, w * (note.end - left) / 6);
          const inset = Math.min(.75, (to - from) / 4);
          ctx.roundRect(from + inset, y(note.hz) - 2, to - from - 2 * inset, 4, 2);
        }
        ctx.fill();
      } else {
        const hop=track?track.hop:step;
        const first=Math.max(0,Math.floor(left/hop));
        const final=Math.ceil((left+6)/hop);
        ctx.fillStyle=color;
        let connected = false;
        for (let i = first; i <= final; i++) {
          const hz = track?track.samples[i]:frames[i]?.[0];
          if (hz) {
            const xx=x(i*hop/step),yy=y(hz);
            if(pitchStyle==='dots')ctx.fillRect(xx-1,yy-1,2,2);
            else if (connected) ctx.lineTo(xx,yy);
            else ctx.moveTo(xx,yy);
          }
          connected = Boolean(hz);
        }
        ctx.stroke();
      }
    }
    function drawReferenceRhythm() {
      if (!rhythm.length) return;
      const baseline = h - .5;
      const maxHeight = h * .16;
      ctx.save();
      const points = [];
      for (let i = Math.floor(left / step) - 1; i <= end + 1; i++) {
        points.push({x: x(i), height: (rhythm[i] || 0) * maxHeight});
      }
      const color = '#c5c1da';
      const fill = ctx.createLinearGradient(0, baseline - maxHeight, 0, baseline);
      fill.addColorStop(0, color + '99');
      fill.addColorStop(1, color + '12');
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(points[0].x, baseline - points[0].height);
      // 中点二次曲线平滑连接上缘，沿节奏区底边闭合填色。
      for (let i = 0; i < points.length - 1; i++) {
        const current = points[i], next = points[i + 1];
        ctx.quadraticCurveTo(current.x, baseline - current.height,
          (current.x + next.x) / 2, baseline - (current.height + next.height) / 2);
      }
      const last = points.at(-1);
      ctx.lineTo(last.x, baseline - last.height);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.lineTo(last.x, baseline);
      ctx.lineTo(points[0].x, baseline);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#f9f8ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playheadX, baseline - h * .18);
      ctx.lineTo(playheadX, baseline);
      ctx.stroke();
      ctx.restore();
    }
    ctx.lineCap='round';ctx.lineWidth=1;ctx.strokeStyle='#e0dcff38';ctx.setLineDash([3,5]);
    ctx.beginPath();
    for(let i=Math.ceil(start/10)*10;i<=end;i+=10){ctx.moveTo(x(i),0);ctx.lineTo(x(i),h*.72);}
    ctx.stroke();ctx.strokeStyle='#aaa5ff99';ctx.beginPath();ctx.moveTo(playheadX,0);ctx.lineTo(playheadX,h*.72);ctx.stroke();
    ctx.setLineDash([]);ctx.strokeStyle='#e3ddff4d';ctx.beginPath();
    for(const y of [.5,h*.72,h-.5]){ctx.moveTo(0,y);ctx.lineTo(w,y);}
    ctx.stroke();stroke(ref,'#aaa9c4',reference);stroke(voice,'#9391ff');
    drawReferenceRhythm();
    const hz=stream && !audio.paused && voice[last]?.[0];
    ctx.save();ctx.fillStyle=hz?'#7979ff':'#9b9ac1';ctx.shadowColor='#9993ff';ctx.shadowBlur=hz?10:4;
    ctx.beginPath();ctx.arc(playheadX,hz?y(hz):h*.72-5,4.6,0,2*Math.PI);ctx.fill();
    ctx.strokeStyle='#f9f8ff';ctx.lineWidth=1.5;ctx.stroke();ctx.restore();
  }
  async function toggle() {
    if(starting || stream){stop(Boolean(stream&&!starting)); return;}
    if(!ref.length){if(url && !controller)loadReference();notify(url?'原唱旋律尚未就绪':'请选择已分离原唱人声的歌曲');return;}
    const id=++take;
    attempts.clear();
    cues=lyrics().map(row=>Math.round((Number(row.time)+offset())/step)).filter(Number.isFinite).sort((a,b)=>a-b);
    starting=true;showStageScore(null);setRecordingControl('starting');
    try {
      const mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
      if(id!==take){mic.getTracks().forEach(t=>t.stop());return;}
      stream=mic; context=new AudioContext();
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
      compressor.connect(reverb).connect(wet).connect(monitor);
      monitor.connect(context.destination);
      updateEffects();
      await context.resume();if(id!==take)return;
      await audio.play();if(id!==take)return;
      comparison.start(mic, {...songInfo(), title:page.querySelector('#singTitle').textContent, referenceUrl:url});
      const samples=new Float32Array(analyser.fftSize), detector=PitchDetector.forFloat32Array(samples.length);
      starting=false;setRecordingControl('recording');status.textContent='跟唱中';
      voice=[]; last=-1; line=-1;
      function tick(){
        if(id!==take)return;
        if(!audio.paused && !audio.seeking){
          delayMs=Number(localStorage.getItem('sing-delay-ms'))||0;
          const t=audio.currentTime-(delayMs/1000+samples.length/(2*context.sampleRate))*audio.playbackRate;
          const i=Math.round(t/step);
          if(i>=0 && i!==last){
            analyser.getFloatTimeDomainData(samples);
            voice[i]=measure(samples,detector,context.sampleRate);
            if(last>=0&&i>last&&i<=last+4){
              for(let j=last+1;j<i;j++)if(!attempts.has(j))attempts.set(j,0);
            }
            if(!attempts.has(i))attempts.set(i,voice[i][0]);
            const idx=lyrics().findLastIndex(row=>Number(row.time)+offset()<=t);
            if(idx!==line||i%20===0){line=idx;showScore();}
            last=i;
          }
        }
        frame=requestAnimationFrame(tick);
      }
      mic.getAudioTracks()[0].onended=()=>{if(id===take){stop();status.textContent='麦克风已断开';}};
      tick();
    }catch(error){if(id===take){stop();status.textContent='等待跟唱';notify(error.name==='NotAllowedError'?'需要允许麦克风才能跟唱':'无法开始跟唱，请检查麦克风和播放设备');}}
  }
  audio.addEventListener('seeking',()=>{if(stream){voice=[];line=-1;last=-1;}});
  audio.addEventListener('ended',()=>{if(stream)stop(true);});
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
  new MutationObserver(()=>{if(page.hidden){comparison.clear();stop();}renderTimeline();}).observe(page,{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',()=>{comparison.clear();stop();});
  stop();
  setPitchStyle(localStorage.getItem('karaoke-pitch-style'));
  return {source,toggle,setPitchStyle,setReferenceArtist};
}
