// 原声和修音版共用时间轴，波形取自原声，切换版本时便于认出同一句。
export function recordingPlayer(root, voice, duration, {clock, icon, beforePlay, notify}) {
  root.className = 'take-player';
  root.innerHTML = `
    <div class="take-versions" role="group" aria-label="试听版本" hidden>
      <button type="button" aria-pressed="true">原声</button>
      <button type="button" aria-pressed="false" disabled>修音后</button>
    </div>
    <div class="take-timeline">
      <div class="take-envelope" aria-hidden="true"></div>
      <i aria-hidden="true"></i>
      <input type="range" min="0" step="0.01" value="0" aria-label="试听进度">
    </div>
    <div class="take-clocks"><b></b><span></span></div>
    <button type="button" class="take-play"><span class="take-play-icon"></span><span class="take-play-label"></span></button>
    <span class="take-compare-tip" hidden>切换版本，可以接着听同一句。</span>`;
  const versions = root.querySelector('.take-versions');
  const tip = root.querySelector('.take-compare-tip');
  const [raw, tuned] = root.querySelectorAll('.take-versions button');
  raw.prepend(icon('mic'));
  tuned.prepend(icon('recordings'));
  const range = root.querySelector('input');
  const rail = root.querySelector('.take-timeline');
  const envelope = root.querySelector('.take-envelope');
  const elapsed = root.querySelector('.take-clocks b');
  const total = root.querySelector('.take-clocks span:last-child');
  const play = root.querySelector('.take-play');
  const playIcon = play.querySelector('.take-play-icon');
  const playLabel = play.querySelector('.take-play-label');
  let disposed = false;
  const tracks = [];
  let selected = 0;

  function length(audio) {
    return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Math.max(0, duration || 0);
  }
  function render() {
    if (disposed) return;
    const audio = tracks[selected];
    const end = length(audio);
    const at = Math.min(audio.currentTime, end);
    range.max = end;
    range.value = at;
    range.disabled = !end;
    range.setAttribute('aria-valuetext', clock(at) + ' / ' + clock(end));
    rail.style.setProperty('--played', (end ? at / end * 100 : 0) + '%');
    elapsed.textContent = clock(at);
    total.textContent = clock(end);
    const label = (audio.paused ? '播放' : '暂停') + (selected ? '修音后' : '原声');
    if (playLabel.textContent !== label) playLabel.textContent = label;
    const symbol = audio.paused ? 'play' : 'pause';
    if (play.dataset.symbol !== symbol) {
      playIcon.replaceChildren(icon(symbol));
      play.dataset.symbol = symbol;
      root.dataset.playing = String(!audio.paused);
    }
    raw.setAttribute('aria-pressed', String(selected === 0));
    tuned.setAttribute('aria-pressed', String(selected === 1));
  }
  function addTrack(blob) {
    const audio = document.createElement('audio');
    audio.hidden = true;
    audio.preload = 'auto';
    audio.src = URL.createObjectURL(blob);
    for (const event of ['timeupdate','loadedmetadata','durationchange','seeked','play','pause','ended']) {
      audio.addEventListener(event, () => { if (audio === tracks[selected]) render(); });
    }
    root.append(audio);
    return audio;
  }
  function start(audio) {
    beforePlay();
    audio.play().catch(error => {
      if (!disposed && audio === tracks[selected] && error.name !== 'AbortError') notify('这段录音暂时无法播放');
    });
  }
  function switchTo(index) {
    if (index === selected || !tracks[index]) return;
    const previous = tracks[selected];
    const position = previous.currentTime;
    const resume = !previous.paused && !previous.ended;
    previous.pause();
    selected = index;
    const audio = tracks[index];
    audio.currentTime = Math.min(position, length(audio));
    if (resume && audio.currentTime < length(audio)) start(audio);
    render();
  }
  function release(audio) {
    audio.pause();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');
    audio.load();
    audio.remove();
  }
  tracks.push(addTrack(voice));
  raw.onclick = () => switchTo(0);
  tuned.onclick = () => switchTo(1);
  play.onclick = () => {
    const audio = tracks[selected];
    if (!audio.paused) audio.pause();
    else {
      if (audio.ended || audio.currentTime >= length(audio)) audio.currentTime = 0;
      start(audio);
    }
  };
  range.oninput = () => { tracks[selected].currentTime = Number(range.value); render(); };
  render();
  // 仅在详情解码一份低采样率包络。超长或不可解码的音频仍使用普通进度条。
  if (duration <= 600 && voice.size <= 24 * 1024 * 1024 && window.OfflineAudioContext) {
    voice.arrayBuffer().then(data => {
      if (!disposed) return new OfflineAudioContext(1, 1, 8000).decodeAudioData(data);
    }).then(buffer => {
      if (!buffer || disposed) return;
      const samples = buffer.getChannelData(0);
      const peaks = Array.from({length:76}, (_, index) => {
        const from = Math.floor(samples.length * index / 76);
        const to = Math.floor(samples.length * (index + 1) / 76);
        let sum = 0;
        for (let i = from; i < to; i += 4) sum += samples[i] ** 2;
        return Math.sqrt(sum / Math.max(1, Math.ceil((to - from) / 4)));
      });
      const max = Math.max(.001, ...peaks);
      for (const peak of peaks) {
        const bar = document.createElement('span');
        bar.style.height = Math.max(4, 92 * peak / max) + '%';
        envelope.append(bar);
      }
      rail.classList.add('has-wave');
    }).catch(() => {});
  }
  return {
    setCorrection(blob) {
      if (!blob || disposed) return;
      if (tracks[1]) {
        switchTo(0);
        release(tracks[1]);
      }
      tracks[1] = addTrack(blob);
      tuned.disabled = false;
      versions.hidden = tip.hidden = false;
      render();
    },
    dispose() { disposed = true; tracks.forEach(release); }
  };
}
