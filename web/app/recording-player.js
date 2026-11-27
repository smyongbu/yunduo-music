// 原声提供录音的时间轴。参考人声和伴奏用录制时的原曲位置、速度与延迟对齐。
export function recordingPlayer(root, voice, duration, {clock, icon, beforePlay, notify, reference, backing, offset = 0, rate = 1, delay = 0}) {
  root.className = 'take-player';
  root.innerHTML = `
    <div class="take-scope">
      <div class="take-scope-head"><strong>录音试听</strong><span>原声波形</span></div>
      <div class="take-plot" aria-hidden="true"></div>
      <div class="take-transport">
        <button class="take-play" type="button" aria-label="播放试听"></button>
        <div class="take-position"><input type="range" min="0" step=".01" value="0" aria-label="试听进度">
        <div class="take-clocks"><b></b><span></span></div></div>
      </div>
    </div>
    <div class="take-channels" role="group" aria-label="试听音轨"></div>`;
  const find = selector => root.querySelector(selector);
  const range = find('input'), play = find('.take-play'), plot = find('.take-plot');
  const meterLabel = find('.take-scope-head span');
  const elapsed = find('.take-clocks b'), total = find('.take-clocks span');
  const bars = Array.from({length:48}, () => plot.appendChild(document.createElement('i')));
  const peaks = new Float32Array(bars.length);
  const tracks = new Map();
  let context, analyser, bins, frame, disposed = false;
  const selected = new Set(['raw']);

  function addButton(key, label, symbol, missing) {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<strong></strong><small></small>';
    button.querySelector('strong').textContent = label;
    button.prepend(icon(symbol));
    find('.take-channels').append(button);
    tracks.set(key,{button, missing, label});
    button.onclick = () => {
      if (selected.has(key)) selected.delete(key);
      else {
        if (key === 'raw') selected.delete('tuned');
        if (key === 'tuned') selected.delete('raw');
        selected.add(key);
      }
      if (!selected.size) master.pause();
      sync(true);
      render();
    };
  }
  addButton('raw','原声','mic','无录音');
  addButton('reference','原唱','sing-play','缺少原唱');
  addButton('tuned','修音','tune','未生成');
  addButton('backing','伴奏','note','缺少伴奏');

  function attach(key, source) {
    if (!source) return;
    const t = tracks.get(key);
    if (t.audio) release(t);
    const audio = document.createElement('audio');
    t.audio = audio;
    audio.hidden = true;
    audio.preload = 'metadata';
    t.objectUrl = source instanceof Blob ? URL.createObjectURL(source) : null;
    audio.src = t.objectUrl || source;
    audio.playbackRate = songTrack(key) ? rate : 1;
    audio.onerror = () => {
      if (disposed || t.audio !== audio) return;
      t.missing = '读取失败';
      selected.delete(key);
      if (key === 'tuned') selected.add('raw');
      if (!selected.size || key === 'raw') master.pause();
      sync(true);
      render();
    };
    if (key !== 'raw') audio.addEventListener('loadedmetadata',() => sync(true));
    root.append(audio);
    if (context) connect(t);
  }
  const songTrack = key => key === 'reference' || key === 'backing';
  attach('raw',voice);
  const master = tracks.get('raw').audio;
  attach('reference',reference);
  attach('backing',backing);

  function connect(t) {
    t.node = context.createMediaElementSource(t.audio);
    t.gain = context.createGain();
    t.node.connect(t.gain).connect(analyser);
  }
  function mix() {
    for (const [key,t] of tracks) {
      if (!t.audio) continue;
      const volume = !selected.has(key) ? 0 : selected.size === 1 ? 1 :
        (key === 'backing' ? .45 : key === 'reference' ? .6 : .85);
      if (t.gain) t.gain.gain.value = volume;
      else t.audio.volume = volume;
    }
  }
  function initAudio() {
    if (!context && window.AudioContext) {
      context = new AudioContext();
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      bins = new Uint8Array(analyser.frequencyBinCount);
      analyser.connect(context.destination);
      for (const t of tracks.values()) if (t.audio) { t.audio.volume = 1; connect(t); }
    }
    mix();
    return context?.resume();
  }
  function sync(force = false) {
    if (disposed) return;
    mix();
    for (const [key,t] of tracks) {
      if (key === 'raw' || !t.audio) continue;
      const a = t.audio;
      const at = songTrack(key) ? offset + (master.currentTime - delay) * rate : master.currentTime;
      if (!selected.has(key) || a.error || at < 0 || at >= a.duration) { a.pause(); continue; }
      if (a.readyState < 1) continue;
      if (Math.abs(a.currentTime - at) > (force ? .025 : .12)) a.currentTime = at;
      if (master.paused || master.ended || master.seeking || master.readyState < 3) a.pause();
      else if (a.paused) a.play().catch(e => {
        if (!disposed && e.name !== 'AbortError' && selected.delete(key)) {
          if (key === 'tuned') selected.add('raw');
          if (!selected.size) master.pause();
          notify(t.label+'暂时无法播放'); mix(); render();
        }
      });
    }
  }
  function paint(live) {
    if (live) analyser.getByteFrequencyData(bins);
    for (let i=0;i<bars.length;i++) {
      let level = peaks[i];
      if (live) {
        const end = Math.min(bins.length, Math.ceil(2 * (bins.length / 2) ** ((i+1)/bars.length)));
        const start = Math.min(end-1, Math.floor(2 * (bins.length / 2) ** (i/bars.length)));
        let max = 0;
        for (let j=start;j<end;j++) max = Math.max(max,bins[j]);
        level = max/255;
      }
      bars[i].style.height = Math.max(3,level*100)+'%';
    }
  }
  function animate() {
    frame = 0;
    if (disposed || master.paused || !analyser) return;
    paint(true);
    frame = requestAnimationFrame(animate);
  }
  function render() {
    if (disposed) return;
    const end = Number.isFinite(master.duration) && master.duration > 0 ? master.duration : duration || 0;
    range.max = end;
    range.value = Math.min(master.currentTime,end);
    range.style.setProperty('--played',(end ? 100 * Number(range.value)/end : 0)+'%');
    range.disabled = !end;
    range.setAttribute('aria-valuetext',clock(master.currentTime)+' / '+clock(end));
    elapsed.textContent = clock(master.currentTime); total.textContent = clock(end);
    play.disabled = !selected.size || !!master.error;
    for (const [key,t] of tracks) {
      t.button.disabled = !t.audio || !!t.audio.error;
      t.button.setAttribute('aria-pressed',String(selected.has(key)));
      t.button.querySelector('small').textContent = t.button.disabled ? t.missing : selected.has(key) ? '已开启' : '已关闭';
    }
    const playing = !master.paused && !master.ended;
    if (root.dataset.playing !== String(playing)) {
      root.dataset.playing = String(playing);
      play.replaceChildren(icon(playing ? 'pause':'play'));
      play.setAttribute('aria-label',playing ? '暂停试听':'播放试听');
      meterLabel.textContent = playing && analyser ? '实时频谱' : '原声波形';
      if (playing && !frame) animate();
      else if (!playing) { cancelAnimationFrame(frame); frame = 0; paint(false); }
    }
  }
  for (const event of ['timeupdate','loadedmetadata','durationchange','playing','pause','waiting','seeking','seeked','ended']) {
    master.addEventListener(event,() => { sync(event==='seeked' || event==='playing'); render(); });
  }
  play.onclick = () => {
    if (!master.paused) { master.pause(); return; }
    beforePlay();
    if (master.ended) master.currentTime = 0;
    Promise.all([initAudio(),master.play()]).catch(e => {
      if (!disposed && e.name !== 'AbortError') { master.pause(); notify('这段录音暂时无法播放'); }
    });
  };
  range.oninput = () => { master.currentTime = Number(range.value); sync(true); render(); };
  function release(t) {
    t.audio.onerror = null;
    t.audio.pause(); t.node?.disconnect(); t.gain?.disconnect();
    t.audio.removeAttribute('src'); t.audio.load(); t.audio.remove();
    if (t.objectUrl) URL.revokeObjectURL(t.objectUrl);
  }
  render();
  // 暂停时显示实际录音的包络，长录音避免额外解码一整份。
  if (duration <= 600 && voice.size <= 24*1024*1024 && window.OfflineAudioContext) {
    voice.arrayBuffer().then(data => !disposed && new OfflineAudioContext(1,1,8000).decodeAudioData(data)).then(buffer => {
      if (!buffer || disposed) return;
      const samples = buffer.getChannelData(0);
      for (let i=0;i<peaks.length;i++) {
        const from = Math.floor(samples.length*i/peaks.length), to = Math.floor(samples.length*(i+1)/peaks.length);
        let sum = 0;
        for (let j=from;j<to;j+=4) sum += samples[j]**2;
        peaks[i] = Math.sqrt(sum/Math.max(1,Math.ceil((to-from)/4)));
      }
      const max = Math.max(.001,...peaks);
      peaks.forEach((v,i) => peaks[i] = .9*v/max);
      if (master.paused) paint(false);
    }).catch(()=>{});
  }
  return {
    setCorrection(blob) {
      if (!disposed && blob) { attach('tuned',blob); sync(true); render(); }
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      for (const t of tracks.values()) if (t.audio) release(t);
      context?.close();
    }
  };
}
