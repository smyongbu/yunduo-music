const tail = 0.75;

export async function renderComparison(vocal, backing, position, rate, delay) {
  const length = vocal.duration + tail;
  const render = async enhanced => {
    const ctx = new OfflineAudioContext(2, Math.ceil(vocal.sampleRate * length), vocal.sampleRate);
    const music = ctx.createBufferSource();
    const musicGain = ctx.createGain();
    music.buffer = backing;
    music.playbackRate.value = rate;
    musicGain.gain.value = .42;
    music.connect(musicGain).connect(ctx.destination);

    const singer = ctx.createBufferSource();
    const vocalGain = ctx.createGain();
    singer.buffer = vocal;
    vocalGain.gain.value = .72;
    vocalGain.connect(ctx.destination);
    if (enhanced) {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -21;
      compressor.knee.value = 16;
      compressor.ratio.value = 2.4;
      compressor.attack.value = .012;
      compressor.release.value = .16;
      const makeup = ctx.createGain();
      makeup.gain.value = 1.16;
      const room = ctx.createConvolver();
      const impulse = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * tail), ctx.sampleRate);
      for (let c = 0; c < impulse.numberOfChannels; c++) {
        const data = impulse.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] = (Math.random()*2-1) * (1-i/data.length)**3;
      }
      room.buffer = impulse;
      const wet = ctx.createGain();
      wet.gain.value = .13;
      singer.connect(compressor).connect(makeup).connect(vocalGain);
      makeup.connect(room).connect(wet).connect(vocalGain);
    } else singer.connect(vocalGain);

    music.start(0, Math.min(position, backing.duration));
    musicGain.gain.setValueAtTime(.42, Math.max(0, vocal.duration-.08));
    musicGain.gain.linearRampToValueAtTime(0, vocal.duration);
    singer.start(0, Math.min(Math.max(0, delay), vocal.duration));
    return ctx.startRendering();
  };
  return Promise.all([render(false), render(true)]);
}

export function setupComparison(page, audio, notify) {
  const preview = document.createElement('section');
  preview.className = 'vocal-comparison';
  preview.hidden = true;
  preview.innerHTML = '<div role="group" aria-label="录后试听"><button type="button" aria-pressed="false">原声</button><button type="button" aria-pressed="false">美化</button><button type="button" disabled>停止试听</button></div><output aria-live="polite"></output>';
  page.querySelector('.song-seek-card').before(preview);
  const [raw, enhanced, stopButton] = preview.querySelectorAll('button');
  const status = preview.querySelector('output');
  let capture, version = 0, player, node, buffers, pending, mode = -1, started = 0;
  function stopPlayback() {
    if (node) {
      node.onended = null;
      node.stop();
      node = null;
    }
    mode = -1;
    raw.setAttribute('aria-pressed','false');
    enhanced.setAttribute('aria-pressed','false');
    stopButton.disabled = true;
  }
  function clear() {
    version++;
    finish(false);
    stopPlayback();
    player?.close().catch(()=>{});
    player = null;
    pending?.abort();
    pending = null;
    buffers = null;
    preview.hidden = true;
  }
  function start(stream) {
    clear();
    if (!window.MediaRecorder) { notify('当前浏览器不支持录后试听'); return; }
    try {
      const recorder = new MediaRecorder(stream);
      const session = {recorder, chunks:[], url:audio.currentSrc, position:audio.currentTime,
        rate:audio.playbackRate, delay:Math.max(0,Number(localStorage.getItem('sing-delay-ms'))||0)/1000,
        version, keep:false};
      recorder.ondataavailable = ({data}) => { if (data.size) session.chunks.push(data); };
      recorder.onstop = () => { if (session.keep) prepare(session); };
      recorder.start(1000);
      capture = session;
    } catch { notify('无法录制试听音频'); }
  }
  function finish(keep) {
    if (!capture) return;
    const session = capture;
    capture = null;
    session.keep = keep;
    if (session.recorder.state !== 'inactive') session.recorder.stop();
  }
  async function prepare(session) {
    if (session.version !== version) return;
    preview.hidden = false;
    raw.disabled = enhanced.disabled = true;
    status.textContent = '正在生成人声试听';
    const controller = new AbortController();
    pending = controller;
    try {
      const decoder = new OfflineAudioContext(2, 1, 44100);
      const [voice, backing] = await Promise.all([
        new Blob(session.chunks).arrayBuffer().then(data=>decoder.decodeAudioData(data)),
        fetch(session.url,{signal:controller.signal}).then(response=>{
          if(!response.ok)throw Error('伴奏读取失败');
          return response.arrayBuffer();
        }).then(data=>decoder.decodeAudioData(data))
      ]);
      if(session.version!==version)return;
      const rendered = await renderComparison(voice,backing,session.position,session.rate,session.delay);
      if(session.version!==version)return;
      buffers = rendered;
      raw.disabled = enhanced.disabled = false;
      status.textContent = '美化含轻压缩和少量混响';
    } catch {
      if(session.version===version)status.textContent='试听生成失败，请重新跟唱';
    } finally {
      if(pending===controller)pending=null;
    }
  }
  async function play(index) {
    if (!buffers) return;
    const id = version;
    try {
      player ??= new AudioContext();
      await player.resume();
      if (id !== version) return;
      const elapsed = mode < 0 ? 0 : player.currentTime-started;
      const position = elapsed < buffers[index].duration ? elapsed : 0;
      stopPlayback();
      audio.pause();
      node = player.createBufferSource();
      node.buffer = buffers[index];
      node.connect(player.destination);
      node.onended = () => { node=null; stopPlayback(); };
      node.start(0,position);
      mode = index;
      started = player.currentTime-position;
      [raw,enhanced][index].setAttribute('aria-pressed','true');
      stopButton.disabled = false;
    } catch { notify('无法播放试听音频'); }
  }
  raw.onclick = () => play(0);
  enhanced.onclick = () => play(1);
  stopButton.onclick = stopPlayback;
  audio.addEventListener('play',stopPlayback);
  audio.addEventListener('pause',()=>{if(capture?.recorder.state==='recording')capture.recorder.pause();});
  audio.addEventListener('playing',()=>{if(capture?.recorder.state==='paused')capture.recorder.resume();});
  audio.addEventListener('seeking',()=>{if(capture){finish(false);notify('跳转后本段试听已重置');}});
  audio.addEventListener('ratechange',()=>{if(capture){finish(false);notify('变速后本段试听已重置');}});
  return {start,finish,clear};
}
