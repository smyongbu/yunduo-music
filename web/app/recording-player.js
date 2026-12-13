import { vocalEnvelope } from './sing-rhythm.js';
import { recordingTiming } from './recording-timing.js';

// 原声提供录音的时间轴。参考人声和伴奏用录制时的原曲位置、速度与延迟对齐。
export function recordingPlayer(root, voice, duration, {clock, icon, beforePlay, notify, openCorrection, openClipEditor, getLyrics, populateLyricRow, paintLyricProgress, reference, backing, trim, initialPosition = 0, offset = 0, rate = 1, delay = 0}) {
  const timeline = recordingTiming({offset, rate, delay});
  const lyricTimeAt = (seconds, lyrics) => lyrics.recordingTime ? seconds : timeline.songTime(seconds) - lyrics.shift;
  // 音频定位会将小数时间舍入到媒体时基。在句首允许 1 毫秒的舍入误差。
  const lyricTolerance = .001;
  root.className = 'take-player';
  root.innerHTML = `
    <section class="take-listen-lyrics" aria-label="试听歌词"><div></div></section>
    <div class="take-scope">
      <div class="take-scope-head"><span>原声波形</span>
        <button type="button" class="take-denoise" role="switch" aria-checked="false">人声降噪</button></div>
      <div class="take-plot" aria-hidden="true"></div>
      <div class="take-scope-head"><span>原唱波形</span><small class="take-reference-status"></small></div>
      <div class="take-plot take-reference-plot" aria-hidden="true"></div>
      <section class="take-clip" aria-label="剪辑片段">
        <button type="button" class="clip-controls">
          <span>起点 <span class="clip-start"></span></span>
          <span class="clip-preview-rail clip-rail" aria-hidden="true"></span>
          <span>终点 <span class="clip-end"></span></span>
        </button>
      </section>
      <div class="take-transport">
        <button class="take-play" type="button" aria-label="播放试听"></button>
        <div class="take-position"><input type="range" min="0" step="any" value="0" aria-label="试听进度">
        <div class="take-clocks"><b></b><span></span></div></div>
      </div>
      <div class="take-voice-volume" id="takeVoiceVolume" hidden>
        <label for="takeVoiceLevel"></label>
        <input id="takeVoiceLevel" type="range" min="0" step="1" value="100">
        <output for="takeVoiceLevel"></output>
      </div>
      <div class="take-channels"><div class="take-voices" role="group" aria-label="切换试听人声"></div></div>
    </div>`;
  const find = selector => root.querySelector(selector);
  const range = find('.take-position input'), play = find('.take-play'), plot = find('.take-plot');
  const referencePlot = find('.take-reference-plot');
  const referenceStatus = find('.take-reference-status');
  const elapsed = find('.take-clocks b'), total = find('.take-clocks span');
  const waveStep = .05;
  const waveWindow = 6;
  const waves = [plot,referencePlot].map((container,index) => {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 96;
    container.append(canvas);
    const context = canvas.getContext('2d');
    const color = index ? '#c5c1da' : '#44ddb1';
    const fill = context?.createLinearGradient(0,0,0,canvas.height);
    fill?.addColorStop(0,color+'99');
    fill?.addColorStop(1,color+'12');
    return {context,color,fill,values:[]};
  });
  const lyricPanel = find('.take-listen-lyrics > div');
  let listenLyrics, shownLine;
  function alignListeningLine(behavior) {
    if (!shownLine || !lyricPanel.clientHeight) return;
    const top = shownLine.offsetTop + shownLine.offsetHeight/2 - lyricPanel.clientHeight*.19;
    lyricPanel.scrollTo({top,behavior:reducedMotion.matches ? 'instant' : behavior});
  }
  const lyricResize = new ResizeObserver(() => alignListeningLine('instant'));
  lyricResize.observe(lyricPanel);
  function refreshLyrics() {
    listenLyrics = getLyrics();
    const {lines,plain} = listenLyrics;
    shownLine = null;
    lyricPanel.replaceChildren();
    lyricPanel.classList.toggle('plain', !lines.length);
    if (!lines.length) {
      lyricPanel.textContent = plain || '暂无歌词';
      return;
    }
    const rows = document.createDocumentFragment();
    for (const cue of lines) {
      const row = document.createElement('div');
      populateLyricRow(row,cue);
      rows.append(row);
    }
    lyricPanel.append(rows);
    showListeningLine();
  }
  function showListeningLine(cursor = master.currentTime) {
    if (!listenLyrics?.lines.length) return;
    const {lines, recordingTime, shift, songDuration} = listenLyrics;
    const position = lyricTimeAt(cursor,listenLyrics);
    const index = lines.findLastIndex(line => line.time <= position + lyricTolerance);
    const row = lyricPanel.children[index];
    if (row !== shownLine) {
      shownLine?.classList.remove('current');
      shownLine?.removeAttribute('aria-current');
      shownLine = row;
      row?.classList.add('current');
      row?.setAttribute('aria-current','true');
      if (row) alignListeningLine(master.paused || master.seeking ? 'instant' : 'smooth');
      else lyricPanel.scrollTop = 0;
    }
    if (row) paintLyricProgress(row,position,lines[index+1]?.time ??
      (recordingTime || songDuration == null ? lyricTimeAt(duration,listenLyrics) : songDuration-shift));
  }
  const clip = find('.take-clip');
  const preview = clip.querySelector('button');
  const previewStart = preview.querySelector('.clip-start'), previewEnd = preview.querySelector('.clip-end');
  const editor = document.createElement('section');
  editor.className = 'clip-editor';
  editor.innerHTML = `
    <div class="clip-lyrics" aria-label="歌词"></div>
    <div class="clip-selected-lyrics" role="group" aria-label="选中歌词">
      <div><small>起点歌词</small><strong></strong><span class="clip-boundary-time"></span></div>
      <div><small>终点歌词</small><strong></strong><span class="clip-boundary-time"></span></div>
    </div>
    <div class="clip-slider"><div class="clip-rail">
      <input aria-label="起点" type="range" min="0" step="0.01">
      <input aria-label="终点" type="range" min="0" step="0.01">
    </div></div>
    <div class="clip-readouts"><span>起点 <output></output></span><button type="button">选择整段</button><span>终点 <output></output></span></div>`;
  const [startControl,endControl] = editor.querySelectorAll('input');
  const [startLabel,endLabel] = editor.querySelectorAll('output');
  const slider = editor.querySelector('.clip-slider'), rail = slider.firstElementChild;
  const lyricView = editor.querySelector('.clip-lyrics');
  let cues = [], currentLine, clipLyrics, lastLyricEnd;
  const selectedLyrics = editor.querySelector('.clip-selected-lyrics');
  const [startLyricTime,endLyricTime] = selectedLyrics.querySelectorAll('.clip-boundary-time');
  const boundaryTexts = selectedLyrics.querySelectorAll('strong');
  function toRecording(time) {
    return clipLyrics.recordingTime ? time : timeline.recordingTime(time+clipLyrics.shift);
  }
  function followLyrics(seconds, scroll = true, followEnd = false) {
    if (!cues.length) return;
    const first = selection?.start ?? 0;
    const last = selection?.end ?? Number(endControl.max);
    const boundaryIndices = [cues.findLastIndex(line => toRecording(line.time) <= first + lyricTolerance),
      cues.findLastIndex(line => toRecording(line.time) < last - lyricTolerance)];
    boundaryIndices.forEach((index,i) => {
      const text = cues[index]?.text || '尚未开始';
      if (boundaryTexts[i].textContent !== text) boundaryTexts[i].textContent = text;
    });
    for (const marked of lyricView.querySelectorAll('.clip-boundary')) marked.classList.remove('clip-boundary');
    for (const index of boundaryIndices) lyricView.children[index]?.classList.add('clip-boundary');
    [...lyricView.children].forEach((line,i) => {
      line.classList.toggle('clip-in-range', i >= boundaryIndices[0] && i <= boundaryIndices[1]);
      line.setAttribute('aria-pressed',String(i >= boundaryIndices[0] && i <= boundaryIndices[1]));
    });
    const songTime = lyricTimeAt(seconds,clipLyrics);
    const index = boundaryIndices[followEnd ? 1 : 0];
    const active = lyricView.children[index];
    if (active !== currentLine) {
      currentLine?.removeAttribute('aria-current');
      currentLine?.classList.remove('current');
      active?.setAttribute('aria-current','true');
      active?.classList.add('current');
      currentLine = active;
    }
    if (active) paintLyricProgress(active,songTime,cues[index+1]?.time ?? lastLyricEnd);
    const anchor = active || lyricView.firstElementChild;
    if (scroll) lyricView.scrollTop = anchor.offsetTop + anchor.offsetHeight/2 - lyricView.clientHeight/2;
  }
  let lyricRange = null;
  const resetClip = editor.querySelector('.clip-readouts button');
  resetClip.onclick = () => {
    lyricRange = null;
    selection = null;
    applySelection(0);
  };
  function pickLine(event) {
    const row = event.target.closest('[role="button"]');
    if (!row || !lyricView.contains(row)) return;
    const index = [...lyricView.children].indexOf(row);
    const max = Number(endControl.max);
    if (toRecording(cues[index].time) >= max) return;
    let [low,high] = lyricRange ?? [index,index];
    if (Math.abs(index-low) <= Math.abs(index-high)) low = index;
    else high = index;
    if (low > high) [low,high] = [high,low];
    lyricRange = [low,high];
    const start = Math.max(0,toRecording(cues[low].time));
    const end = cues[high+1] ? Math.min(max,toRecording(cues[high+1].time)) : max;
    selection = {start,end};
    applySelection(start, false);
  }
  lyricView.onclick = pickLine;
  lyricView.onkeydown = event => {
    if (cues.length && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      pickLine(event);
    }
  };
  preview.onclick = () => {
    closeVoiceVolume();
    master.pause();
    clipLyrics = getLyrics();
    const clipEnd = lyricTimeAt(Number(endControl.max),clipLyrics);
    const clipStart = lyricTimeAt(0,clipLyrics);
    const {lines,plain,recordingTime,shift,songDuration} = clipLyrics;
    // Keep a line already in progress at the start, and its original end for word fill.
    cues = lines.filter((line,i) => line.time < clipEnd && (lines[i+1]?.time ?? Infinity) > clipStart);
    lastLyricEnd = lines.find(line => line.time >= clipEnd)?.time ??
      (recordingTime || songDuration == null ? clipEnd : songDuration-shift);
    currentLine = null;
    lyricView.replaceChildren();
    for (const cue of cues) {
      const line = document.createElement('div');
      line.setAttribute('role','button');
      line.tabIndex = 0;
      populateLyricRow(line,cue);
      lyricView.append(line);
    }
    selectedLyrics.hidden = !cues.length;
    if (!cues.length) lyricView.textContent = plain || '暂无歌词';
    const before = bounds(previewParts);
    openClipEditor(editor,preview,returnToDetails => {
      const from = bounds(editorParts);
      returnToDetails();
      animateClip(from,previewParts);
    });
    lyricRange = null;
    followLyrics(selection?.start ?? 0);
    animateClip(before,editorParts);
    if (!reducedMotion.matches) lyricView.animate([{opacity:0},{opacity:1}],{duration:320});
  };
  const previewParts = [previewStart.parentElement,preview.querySelector('.clip-rail'),previewEnd.parentElement];
  const editorParts = [startLabel.parentElement,rail,endLabel.parentElement];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const bounds = elements => elements.map(el => el.getBoundingClientRect());
  function animateClip(before,targets) {
    if (reducedMotion.matches) return;
    const phone = root.closest('#phoneApp');
    const scale = phone.getBoundingClientRect().width / phone.offsetWidth || 1;
    targets.forEach(el => el.getAnimations().forEach(animation => animation.cancel()));
    const after = bounds(targets);
    const timing = {duration:320,easing:'cubic-bezier(.22,.7,.2,1)'};
    targets.forEach((el,i) => {
      const to = after[i];
      const from = before[i];
      const dx = (from.left-to.left)/scale, dy = (from.top-to.top)/scale;
      const initial = {translate:dx+'px '+dy+'px'};
      const final = {translate:'0px 0px'};
      if (el.classList.contains('clip-rail')) {
        initial.width = from.width/scale+'px';
        final.width = to.width/scale+'px';
      }
      el.animate([initial,final],timing);
    });
  }
  let drag;
  function secondsAt(event) {
    const bounds = rail.getBoundingClientRect();
    return (event.clientX-bounds.left)*Number(endControl.max)/bounds.width;
  }
  slider.onpointerdown = event => {
    if (!event.isPrimary || event.button!==0) return;

    const at=secondsAt(event), start=Number(startControl.value), end=Number(endControl.value);
    const control=at<(start+end)/2 ? startControl : endControl;
    const delta=Number(control.value)-at;
    const nearHandle=Math.abs(delta)*rail.clientWidth <= 24*Number(endControl.max);
    drag={control,offset:nearHandle ? delta : 0};
    slider.setPointerCapture(event.pointerId);
    control.focus({preventScroll:true});
    slider.onpointermove(event);
  };
  slider.onpointermove = event => {
    if (!drag || !event.isPrimary) return;
    drag.control.value=secondsAt(event)+drag.offset;
    changeClip(drag.control);
  };
  slider.onlostpointercapture = () => {
    if (drag) snapClipToLyrics(drag.control);
    drag = null;
  };
  let selection = trim && trim.start >= 0 && trim.end > trim.start ? {...trim} : null;
  function clipTime(value) {
    const hundredths=Math.round(value*100);
    return clock(Math.floor(hundredths/100)) + '.' + String(hundredths%100).padStart(2,'0');
  }
  function changeClip(changed) {
    lyricRange = null;
    const end = Number(endControl.max);
    if (!(end > 0)) return;
    const gap = Math.min(.01,end);
    const start = Math.min(Number(startControl.value),end-gap);
    const lastStep = Math.floor(end * 100) / 100;
    const stop = Number(endControl.value) >= lastStep ? end : Math.max(Number(endControl.value),gap);
    selection = changed === startControl ? {start:Math.min(start,stop-gap),end:stop} :
      {start,end:Math.max(stop,start+gap)};
    applyClipBoundary(changed);
  }
  function applyClipBoundary(control) {
    const followEnd = control === endControl;
    applySelection(followEnd ? selection.end : selection.start, true, followEnd);
  }
  function applySelection(cursor, scroll = true, followEnd = false) {
    master.pause();
    master.currentTime = cursor;
    render();
    followLyrics(cursor, scroll, followEnd);
    root.dispatchEvent(new Event('take-trim-change',{bubbles:true}));
  }
  function snapClipToLyrics(control) {
    if (!selection || !cues.length) return;
    const max = Number(endControl.max);
    const first = cues.findLast(line => toRecording(line.time) <= selection.start + lyricTolerance);
    const next = cues.find(line => toRecording(line.time) >= selection.end - lyricTolerance);
    selection = {
      start:first ? Math.max(0,toRecording(first.time)) : 0,
      end:next ? Math.min(max,toRecording(next.time)) : max
    };
    applyClipBoundary(control);
  }
  for (const control of [startControl,endControl]) {
    control.oninput = () => changeClip(control);
    control.onchange = () => snapClipToLyrics(control);
  }
  const tracks = new Map();
  let context, frame, disposed = false;
  let selectedVoice = 'raw', editedVoice = 'raw';
  let backingOn = false;
  const isOn = key => key === 'backing' ? backingOn : selectedVoice === key;
  const voicePanel = find('.take-voice-volume');
  const voiceSlider = voicePanel.querySelector('input');
  function dismissVoiceVolume(event) {
    if (event.target.closest('.take-denoise')) return;
    if (event.target.closest('.take-listen-lyrics,.take-plot,.take-scope-head')) closeVoiceVolume();
  }
  root.addEventListener('pointerdown',dismissVoiceVolume);
  const voiceLabel = voicePanel.querySelector('label');
  const voiceValue = voicePanel.querySelector('output');

  function displayLevel() {
    const percent = voiceSlider.value + '%';
    voiceValue.value = percent;
    voiceSlider.setAttribute('aria-valuetext',percent);
    const min = Number(voiceSlider.min);
    const fraction = (voiceSlider.valueAsNumber - min) / (Number(voiceSlider.max) - min);
    voiceSlider.style.setProperty('--played',100 * fraction + '%');
  }
  voiceSlider.oninput = () => {
    tracks.get(selectedVoice).level = voiceSlider.valueAsNumber;
    displayLevel();
    mix();
  };
  function closeVoiceVolume() {
    if (voicePanel.hidden) return false;
    const button = tracks.get(selectedVoice).button;
    button.setAttribute('aria-expanded','false');
    if (document.activeElement === voiceSlider) button.focus({preventScroll:true});
    voicePanel.hidden = true;
    return true;
  }
  function selectVoice(key) {
    const changed = selectedVoice !== key;
    if (closeVoiceVolume() && !changed) return;
    selectedVoice = key;
    if (key !== 'reference') editedVoice = key;
    const track = tracks.get(key);
    voiceLabel.textContent = track.label + '音量';
    voiceSlider.min = key === 'tuned' ? 50 : 0;
    voiceSlider.max = key === 'reference' || !window.AudioContext ? 100 : 200;
    voiceSlider.value = track.level;
    displayLevel();
    voicePanel.hidden = false;
    track.button.setAttribute('aria-expanded','true');
    voiceSlider.focus({preventScroll:true});
    if (changed) { sync(true); render(); }
  }
  function fallback(key) {
    if (key === 'backing') backingOn = false;
    else {
      if (key === editedVoice) editedVoice = 'raw';
      if (key === selectedVoice) { closeVoiceVolume(); selectedVoice = 'raw'; }
    }
  }

  function addButton(key, label, missing) {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<strong></strong><small></small>';
    button.querySelector('strong').textContent = label;
    if (key === 'backing') button.prepend(icon('note'));

    find(key === 'backing' ? '.take-channels' : '.take-voices').append(button);
    tracks.set(key,{button, missing, label, level:key === 'backing' ? 45 : 100});
    button.onclick = () => {
      if (key === 'tuned' && (correcting || !tracks.get(key).audio) && openCorrection) {
        closeVoiceVolume();
        return openCorrection();
      }
      if (key !== 'backing') return selectVoice(key);
      backingOn = !backingOn;
      sync(true);
      render();
    };
  }
  addButton('raw','原声','无录音');
  addButton('tuned','修音','未生成');
  let correcting = false, correctionLabel = '';
  addButton('reference','原唱','缺少原唱');
  addButton('backing','伴奏','缺少伴奏');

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
    audio.defaultPlaybackRate = audio.playbackRate = songTrack(key) ? timeline.rate : 1;
    audio.onerror = () => {
      if (disposed || t.audio !== audio) return;
      t.missing = '读取失败';
      fallback(key);
      if (key === 'raw') master.pause();
      sync(true);
      render();
    };
    if (key !== 'raw') audio.addEventListener('loadedmetadata',() => sync(true));
    root.append(audio);
    if (context) connect(t,key);
  }
  const songTrack = key => key === 'reference' || key === 'backing';
  attach('raw',voice);
  const master = tracks.get('raw').audio;
  if (selection || initialPosition) {
    master.addEventListener('loadedmetadata', () => {
      master.currentTime = Math.min(master.duration,selection?.start ?? initialPosition);
    }, {once:true});
  }
  attach('reference',reference);
  attach('backing',backing);

  const denoise = root.querySelector('.take-denoise');
  let filtered = false, loaded = false;
  function routeVoice(t) {
    t.node.disconnect();
    t.filter?.port.postMessage('stop');
    t.filter?.disconnect();
    if (filtered) {
      t.filter = new AudioWorkletNode(context,'vocal-filter',{outputChannelCount:[2]});
      t.node.connect(t.filter).connect(t.gain);
    } else {
      t.filter = null;
      t.node.connect(t.gain);
    }
  }
  denoise.onclick = async () => {
    denoise.disabled = true;
    try {
      if (!loaded) {
        await initAudio();
        await context.audioWorklet.addModule(new URL('./vocal-filter.js',import.meta.url));
        if (disposed) return;
        loaded = true;
      }
      filtered = !filtered;
      for (const [key,t] of tracks) if (t.audio && !songTrack(key)) routeVoice(t);
    } catch {
      filtered = false;
      loaded = false;
      if (disposed) return;
      for (const [key,t] of tracks) if (t.node && !songTrack(key)) routeVoice(t);
      notify('当前环境无法启用人声降噪');
    } finally {
      denoise.setAttribute('aria-checked',String(filtered));
      denoise.disabled = false;
    }
  };

  function connect(t,key) {
    t.node = context.createMediaElementSource(t.audio);
    t.gain = context.createGain();
    t.gain.connect(context.destination);
    if (songTrack(key)) t.node.connect(t.gain);
    else routeVoice(t);
  }
  function mix() {
    for (const [key,t] of tracks) {
      if (!t.audio) continue;
      const volume = isOn(key) ? t.level / 100 : 0;
      // 首次播放前媒体元素最多为 1，播放时由各自的增益节点负责放大。
      if (t.gain) t.gain.gain.value = volume;
      else t.audio.volume = Math.min(1,volume);
    }
  }
  function initAudio() {
    if (!context && window.AudioContext) {
      context = new AudioContext();
      for (const [key,t] of tracks) if (t.audio) { t.audio.volume = 1; connect(t,key); }
    }
    mix();
    return context?.resume();
  }
  function sync(force = false, cursor = master.currentTime) {
    if (disposed) return;
    mix();
    for (const [key,t] of tracks) {
      if (key === 'raw' || !t.audio) continue;
      const a = t.audio;
      const at = songTrack(key) ? timeline.songTime(cursor) : cursor;
      if (!isOn(key) || a.error || at < 0 || at >= a.duration) { a.pause(); continue; }
      if (a.readyState < 1) continue;
      const drift = Math.abs(a.currentTime - at) / a.defaultPlaybackRate;
      if (drift > (force ? .01 : .06)) a.currentTime = at;
      if (master.paused || master.ended || master.seeking || master.readyState < 3) a.pause();
      else if (a.paused) a.play().catch(e => {
        if (!disposed && t.audio === a && e.name !== 'AbortError' && isOn(key)) {
          fallback(key);
          notify(t.label+'暂时无法播放'); mix(); render();
        }
      });
    }
  }
  function updateWavePosition(cursor = master.currentTime) {
    const left = cursor-waveWindow/2;
    const first = Math.floor(left/waveStep);
    const last = Math.ceil((left+waveWindow)/waveStep);
    for (const {context, color, fill, values} of waves) {
      if (!context) continue;
      const {width,height} = context.canvas;
      const baseline = height-1;
      const x = index => (index*waveStep-left)*width/waveWindow;
      const amplitude = index => (values[index] ?? 0)*baseline*.9;
      context.clearRect(0,0,width,height);
      context.fillStyle = color;
      context.globalAlpha = .25;
      context.fillRect(0,baseline,width,1);
      context.globalAlpha = 1;
      context.beginPath();
      const y = index => baseline-amplitude(index);
      context.moveTo(x(first),y(first));
      const corner = .12;
      const cornerWidth = corner*waveStep*width/waveWindow;
      for (let i=first+1; i<last; i++) {
        const pointX = x(i), pointY = y(i);
        context.lineTo(pointX-cornerWidth,pointY+(y(i-1)-pointY)*corner);
        context.quadraticCurveTo(pointX,pointY,
          pointX+cornerWidth,pointY+(y(i+1)-pointY)*corner);
      }
      context.lineTo(x(last),y(last));
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.stroke();
      context.lineTo(x(last),baseline);
      context.lineTo(x(first),baseline);
      context.closePath();
      context.fillStyle = fill;
      context.fill();
    }
  }
  function animate() {
    frame = 0;
    if (disposed || master.paused) return;
    const cursor = master.currentTime;
    if (selection && cursor >= selection.end) {
      master.pause();
      master.currentTime=selection.end;
      return;
    }
    sync(false,cursor);
    const {from,to} = playbackBounds();
    renderCursor(from,to,cursor);
    frame = requestAnimationFrame(animate);
  }
  function playbackBounds() {
    const end = Number.isFinite(master.duration) && master.duration > 0 ? master.duration : duration || 0;
    const from = Math.max(0,Math.min(selection?.start || 0,end));
    const to = Math.min(selection?.end ?? end,end);
    return {end,from,to};
  }
  function renderCursor(from,to,cursor) {
    const position = Math.max(from,Math.min(cursor,to));
    updateWavePosition(position);
    showListeningLine(position);
    range.value = position;
    const length = Math.max(0,to-from);
    range.style.setProperty('--played',(length ? 100*(position-from)/length : 0)+'%');
    const displayPosition = (selection ? clipTime : clock)(position);
    if (elapsed.textContent !== displayPosition) {
      elapsed.textContent = displayPosition;
      range.setAttribute('aria-valuetext',displayPosition+' / '+total.textContent);
    }
  }
  function render() {
    if (disposed) return;
    const {end,from,to} = playbackBounds();
    resetClip.disabled = from === 0 && to === end;
    startControl.max=endControl.max=end;
    startControl.value=from;
    endControl.value=to;
    for (const target of [clip,editor]) {
      target.style.setProperty('--from',(end ? 100*from/end : 0)+'%');
      target.style.setProperty('--to',(end ? 100*to/end : 100)+'%');
    }
    startLyricTime.textContent = clock(Math.floor(from));
    endLyricTime.textContent = clock(Math.floor(to));
    startLabel.value=clipTime(from);
    endLabel.value=clipTime(to);
    previewStart.textContent=startLabel.value;
    previewEnd.textContent=endLabel.value;
    preview.setAttribute('aria-label', '编辑剪辑片段，起点 '+startLabel.value+'，终点 '+endLabel.value);
    startControl.setAttribute('aria-valuetext',startLabel.value);
    endControl.setAttribute('aria-valuetext',endLabel.value);
    range.min = from;
    range.max = to;
    range.disabled = to <= from;
    total.textContent = (selection ? clipTime : clock)(to);
    renderCursor(from,to,master.currentTime);
    range.setAttribute('aria-valuetext',elapsed.textContent+' / '+total.textContent);
    play.disabled = !!master.error;
    for (const [key,t] of tracks) {
      const opensDialog = key === 'tuned' && (correcting || !t.audio) && !!openCorrection;
      t.button.disabled = !opensDialog && (!t.audio || !!t.audio.error);
      if (key !== 'backing' && !opensDialog && !t.button.disabled) {
        t.button.setAttribute('aria-controls',voicePanel.id);
        t.button.setAttribute('aria-expanded',String(isOn(key) && !voicePanel.hidden));
      }
      if (opensDialog) {
        t.button.removeAttribute('aria-controls');
        t.button.removeAttribute('aria-expanded');
        t.button.setAttribute('aria-haspopup','dialog');
      }
      else t.button.removeAttribute('aria-haspopup');
      t.button.setAttribute('aria-pressed',String(isOn(key) && !t.button.disabled));
      t.button.querySelector('small').textContent = key === 'tuned' && correcting ? correctionLabel : (t.button.disabled || opensDialog ? t.missing : '');
    }
    const playing = !master.paused && !master.ended;
    if (root.dataset.playing !== String(playing)) {
      root.dataset.playing = String(playing);
      play.replaceChildren(icon(playing ? 'sing-pause':'sing-play'));
      play.setAttribute('aria-label',playing ? '暂停试听':'播放试听');
      if (playing && !frame) animate();
      else if (!playing) { cancelAnimationFrame(frame); frame = 0; }
    }
  }
  for (const event of ['timeupdate','loadedmetadata','durationchange','playing','pause','waiting','seeking','seeked','ended']) {
    master.addEventListener(event,() => {
      if (selection && !master.paused && master.currentTime >= selection.end) {
        master.pause();
        master.currentTime=selection.end;
      }
      sync(event==='seeked' || event==='playing'); render();
    });
  }
  play.onclick = () => {
    if (!master.paused) { master.pause(); return; }
    beforePlay();
    if (master.ended || (selection && (master.currentTime < selection.start || master.currentTime >= selection.end))) master.currentTime = selection?.start || 0;
    Promise.all([initAudio(),master.play()]).catch(e => {
      if (!disposed && e.name !== 'AbortError') { master.pause(); notify('这段录音暂时无法播放'); }
    });
  };
  range.oninput = () => { master.currentTime = range.valueAsNumber; sync(true); render(); };
  function release(t) {
    t.audio.onerror = null;
    t.filter?.port.postMessage('stop');
    t.audio.pause(); t.node?.disconnect(); t.filter?.disconnect(); t.gain?.disconnect();
    t.audio.removeAttribute('src'); t.audio.load(); t.audio.remove();
    if (t.objectUrl) URL.revokeObjectURL(t.objectUrl);
  }
  render();
  async function readWave(source, start, speed) {
    if (!window.OfflineAudioContext || duration>600) throw Error();
    const sizeLimit = (source instanceof Blob && reference !== voice ? 24 : 64)*1024*1024;
    const blob = source instanceof Blob ? source : await fetch(source,{signal:waveRequest.signal}).then(response => {
      if (!response.ok || Number(response.headers.get('Content-Length'))>sizeLimit) throw Error();
      return response.blob();
    });
    if (blob.size>sizeLimit || disposed) throw Error();
    const buffer=await new OfflineAudioContext(1,1,8000).decodeAudioData(await blob.arrayBuffer());
    if (disposed) return [];
    const samples=buffer.getChannelData(0);
    const values=Array.from({length:Math.ceil(duration/waveStep)}, (_,i) => {
      const from=Math.max(0,Math.floor((start+i*waveStep*speed)*buffer.sampleRate));
      const to=Math.min(samples.length,Math.floor((start+(i+1)*waveStep*speed)*buffer.sampleRate));
      let sum=0, count=0;
      for (let j=from;j<to;j+=4) { sum+=samples[j]**2; count++; }
      return count ? Math.sqrt(sum/count) : 0;
    });
    return vocalEnvelope(values,waveStep);
  }
  const waveRequest=new AbortController();
  const rawWave = readWave(voice,0,1);
  rawWave.then(values => {
    if (disposed) return;
    waves[0].values = values;
    updateWavePosition();
  }).catch(()=>{});
  if (reference) {
    referenceStatus.textContent='加载中…';
    const referenceStart = timeline.songTime(0);
    const referenceWave = reference === voice && !referenceStart && timeline.rate === 1
      ? rawWave : readWave(reference,referenceStart,timeline.rate);
    referenceWave.then(values=>{
      if (disposed) return;
      waves[1].values = values;
      updateWavePosition();
      referenceStatus.textContent='';
    }).catch(()=>{
      if (!disposed) referenceStatus.textContent='波形暂不可用';
    });
  } else {
    referenceStatus.textContent='缺少原唱';
  }
  return {
    refreshLyrics,
    isDenoised: () => filtered,
    getVocalEdit() {
      return {kind:editedVoice === 'tuned' ? 'tuned' : 'voice',gain:tracks.get(editedVoice).level/100,
        denoise:filtered,trim:selection && {...selection}};
    },
    getTrim() { return selection && {...selection}; },
    setCorrecting(value,percent = null) {
      const label = percent === null ? '修音中' : percent+'%';
      if (correcting === value && (!value || correctionLabel === label)) return;
      correcting = value;
      correctionLabel = label;
      render();
    },
    setCorrection(blob) {
      if (!disposed && blob) { attach('tuned',blob); sync(true); render(); }
    },
    closeVoiceVolume,
    pause() { closeVoiceVolume(); master.pause(); },
    dispose() {
      disposed = true;
      root.removeEventListener('pointerdown',dismissVoiceVolume);
      lyricResize.disconnect();
      waveRequest.abort();
      cancelAnimationFrame(frame);
      for (const t of tracks.values()) if (t.audio) release(t);
      context?.close();
    }
  };
}
