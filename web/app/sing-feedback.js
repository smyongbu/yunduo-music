import { measure, PitchDetector, scoreLine, step } from './sing-analysis.js';

export function setup({audio, page, panel, button, lyrics, offset, notify}) {
  const view = document.createElement('section');
  view.className = 'sing-feedback';
  view.hidden = true;
  view.innerHTML = '<header><strong>跟唱</strong><output aria-live="polite"></output></header><canvas aria-label="上方为音准，下方为节奏。灰色为原唱，绿色为本人"></canvas><footer><span>原唱 · <b>本人</b></span><label>延迟补偿 <input type="number" min="0" max="800" step="10" aria-label="延迟补偿毫秒"> ms</label></footer>';
  panel.after(view);
  const canvas = view.querySelector('canvas'), ctx = canvas.getContext('2d');
  const status = view.querySelector('output'), delayInput = view.querySelector('input');
  delayInput.value = localStorage.getItem('sing-delay-ms') || '0';
  delayInput.onchange = () => {
    delayInput.value = Math.max(0, Math.min(800, Number(delayInput.value) || 0));
    localStorage.setItem('sing-delay-ms', delayInput.value);
  };
  let url = '', generation = 0, take = 0, ref = [], voice = [], frame = 0;
  let stream, context, worker, controller, starting = false, first = 0, last = -1, line = -1;
  const cache = new Map();
  const results = new Map();
  function stop() {
    if (stream || starting) {
      const scores = [...results.values()];
      const mean = key => Math.round(scores.reduce((sum, item) => sum + item[key], 0) / scores.length);
      status.textContent = scores.length
        ? scores.length+' 句 · 音准 '+mean('pitch')+' · 节奏 '+mean('rhythm')
        : '本次还没有完整演唱一句';
    }
    take++;
    starting = false;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    context?.close().catch(() => {});
    context = null;
    button.textContent = '跟唱评分';
    button.setAttribute('aria-pressed','false');
  }
  async function source(next) {
    if (next === url) { stop(); voice=[]; return; }
    const id = ++generation;
    stop();
    worker?.terminate();
    controller?.abort();
    controller = new AbortController();
    url = next;
    ref = []; voice = []; line = -1;
    view.hidden = !url;
    if (!url) return;
    status.textContent = '正在提取原唱旋律';
    draw();
    try {
      if (cache.has(url)) ref = cache.get(url);
      else {
        const response = await fetch(url, {signal:controller.signal});
        if (!response.ok) throw Error();
        const offline = new OfflineAudioContext(1, 1, 16000);
        const buffer = await offline.decodeAudioData(await response.arrayBuffer());
        if (generation !== id) return;
        const samples = buffer.getChannelData(0).slice();
        worker = new Worker(new URL('./sing-reference.js', import.meta.url), {type:'module'});
        worker.onmessage = ({data}) => {
          if (id !== generation) return;
          worker.terminate(); worker = null;
          cache.set(url, data);
          if (cache.size > 3) cache.delete(cache.keys().next().value);
          ref = data; ready();
        };
        worker.onerror = () => { if(id===generation) status.textContent='原唱旋律分析失败'; };
        worker.postMessage({samples, rate:buffer.sampleRate}, [samples.buffer]);
        return;
      }
      ready();
    } catch { if (generation === id) status.textContent = '原唱人声读取失败'; }
  }
  function ready() { status.textContent = '等待跟唱'; draw(); }
  function draw() {
    if (view.hidden || page.hidden) return;
    const w = canvas.clientWidth, h = canvas.clientHeight, scale = devicePixelRatio;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w*scale) || canvas.height !== Math.round(h*scale)) {
      canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
    }
    ctx.setTransform(scale,0,0,scale,0,0); ctx.clearRect(0,0,w,h);
    const pos = audio.currentTime, start = Math.max(0,Math.floor((pos-3)/step)), end = Math.ceil((pos+3)/step);
    const x = i => w*(0.5+(i*step-pos)/6);
    const y = hz => Math.max(5, Math.min(h*.70, h*.38 - Math.log2(hz/240)*h*.19));
    function stroke(frames,color) {
      ctx.strokeStyle=color; ctx.lineWidth=2; ctx.beginPath();
      let connected=false;
      for(let i=start;i<=end;i++){
        const hz=frames[i]?.[0];
        if(hz){if(connected)ctx.lineTo(x(i),y(hz));else ctx.moveTo(x(i),y(hz));}
        connected=!!hz;
      }
      ctx.stroke();ctx.beginPath();
      for(let i=start;i<=end;i++){
        const height=Math.min(h*.12,(frames[i]?.[1]||0)*h*.9);
        ctx.moveTo(x(i),h*.85-height);ctx.lineTo(x(i),h*.85+height);
      }
      ctx.stroke();
    }
    ctx.strokeStyle='#818c913d';ctx.beginPath();ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.moveTo(0,h*.73);ctx.lineTo(w,h*.73);ctx.stroke();
    stroke(ref,'#929da2');stroke(voice,'#00d994');
    const hz=stream && !audio.paused && voice[last]?.[0];
    if(hz){ctx.fillStyle='#00d994';ctx.beginPath();ctx.arc(w/2,y(hz),4,0,2*Math.PI);ctx.fill();}
  }
  function finishLine(index,end) {
    const entry=lyrics()[index];
    if(!entry)return;
    const start=Math.round((Number(entry.time)+offset())/step);
    if(start<first || end<=start)return;
    const result=scoreLine(ref,voice,start,end);
    if(result)results.set(index,result);
    if(result)status.textContent='第 '+(index+1)+' 句 · 音准 '+result.pitch+' · 节奏 '+result.rhythm;
  }
  async function toggle() {
    if(starting || stream){stop(); return;}
    if(!ref.length){notify(url?'原唱旋律尚未就绪':'请选择已分离原唱人声的歌曲');return;}
    const id=++take;
    results.clear();
    starting=true;button.textContent='取消跟唱';
    try {
      const mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
      if(id!==take){mic.getTracks().forEach(t=>t.stop());return;}
      stream=mic; context=new AudioContext();
      const analyser=context.createAnalyser(); analyser.fftSize=2048;
      context.createMediaStreamSource(mic).connect(analyser);
      await context.resume();if(id!==take)return;
      await audio.play();if(id!==take)return;
      const samples=new Float32Array(analyser.fftSize), detector=PitchDetector.forFloat32Array(samples.length);
      starting=false;button.textContent='结束跟唱';button.setAttribute('aria-pressed','true');status.textContent='跟唱中';
      voice=[]; first=Math.floor(audio.currentTime/step); last=-1; line=-1;
      function tick(){
        if(id!==take)return;
        if(!audio.paused && !audio.seeking){
          const t=audio.currentTime-(Number(delayInput.value)/1000+samples.length/(2*context.sampleRate))*audio.playbackRate;
          const i=Math.round(t/step);
          if(i>=0 && i!==last){
            analyser.getFloatTimeDomainData(samples);
            voice[i]=measure(samples,detector,context.sampleRate);
            const idx=lyrics().findLastIndex(row=>Number(row.time)+offset()<=t);
            if(idx!==line){if(idx===line+1)finishLine(line,i);line=idx;}
            last=i;
          }
        }
        draw();frame=requestAnimationFrame(tick);
      }
      mic.getAudioTracks()[0].onended=()=>{if(id===take){stop();status.textContent='麦克风已断开';}};
      tick();
    }catch(error){if(id===take){stop();status.textContent='等待跟唱';notify(error.name==='NotAllowedError'?'需要允许麦克风才能跟唱':'无法开始跟唱，请检查麦克风和播放设备');}}
  }
  audio.addEventListener('seeking',()=>{if(stream){voice=[];line=-1;first=Math.ceil(audio.currentTime/step);last=-1;}});
  audio.addEventListener('ended',()=>{if(stream)finishLine(line,last+1);stop();});
  audio.addEventListener('timeupdate',()=>{if(!stream)draw();});
  new MutationObserver(()=>{if(page.hidden){stop();}else draw();}).observe(page,{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',stop);
  stop();
  return {source,toggle};
}
