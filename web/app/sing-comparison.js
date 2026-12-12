import {saveTake} from './recorded-songs.js';

export const vocalPresets = {
  natural: {name:'自然', low:0, high:0, threshold:-19, ratio:2, room:12},
  warm: {name:'温暖', low:3, high:-1.5, threshold:-22, ratio:2.4, room:18},
  bright: {name:'明亮', low:-2, high:3, threshold:-21, ratio:2.6, room:10},
  ktv: {name:'KTV', low:1, high:1, threshold:-24, ratio:3, room:35}
};

const tail = 0.75;

export async function renderComparison(vocal, backing, position, rate, delay, {tone='natural',reverb=.2} = {}) {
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
      const preset = vocalPresets[tone];
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = preset.threshold;
      compressor.knee.value = 16;
      compressor.ratio.value = preset.ratio;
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
      wet.gain.value = reverb * .65;
      const warmth=ctx.createBiquadFilter(), clarity=ctx.createBiquadFilter();
      warmth.type='lowshelf'; warmth.frequency.value=300;
      warmth.gain.value=preset.low;
      clarity.type='highshelf'; clarity.frequency.value=3000;
      clarity.gain.value=preset.high;
      singer.connect(warmth).connect(clarity).connect(compressor).connect(makeup).connect(vocalGain);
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

export function mountVocalComparison(settings) {
  const preview = document.createElement('section');
  preview.className = 'vocal-comparison';
  preview.innerHTML = '<div hidden role="group" aria-label="录后试听"><button type="button" aria-pressed="false">原声</button><button type="button" aria-pressed="false">美化</button><button type="button" disabled>停止试听</button></div><output aria-live="polite"></output>';
  settings.append(preview);
  const [raw, enhanced, stopButton] = preview.querySelectorAll('button');
  return {raw, enhanced, stopButton, status:preview.querySelector('output')};
}

export function setupComparison(settings, audio, notify, effects) {
  const {raw, enhanced, stopButton, status} = mountVocalComparison(settings);
  let capture, recording, revision = 0, version = 0, player, node, buffers, pending, mode = -1, started = 0;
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
    recording = null;
    setPlaybackAvailability(false);
    status.textContent = '';
  }
  function setPlaybackAvailability(enabled) {
    raw.disabled = enhanced.disabled = !enabled;
  }
  setPlaybackAvailability(false);
  function start(stream, song) {
    clear();
    if (!window.MediaRecorder) { notify('当前浏览器不支持录后试听'); return; }
    try {
      const recorder = new MediaRecorder(stream);
      const timing = {position:audio.currentTime, rate:audio.playbackRate,
        delay:Math.min(800,Math.max(0,Number(localStorage.getItem('sing-delay-ms'))||0))/1000};
      const session = {recorder, chunks:[], url:audio.currentSrc, ...timing,
        version, keep:false};
      recorder.ondataavailable = ({data}) => { if (data.size) session.chunks.push(data); };
      const created = Date.now();
      recorder.onstop = async () => {
        if (!session.keep) return;
        if (!session.chunks.length) { notify('录音不足 3 秒，未保存'); return; }
        const voice = new Blob(session.chunks, {type:recorder.mimeType || session.chunks[0].type});
        let decoded;
        try {
          const decoder = new OfflineAudioContext(2, 1, 44100);
          decoded = await decoder.decodeAudioData(await voice.arrayBuffer());
        } catch {
          notify('无法读取录音，未保存');
          return;
        }
        if (decoded.length < decoded.sampleRate * 3) { notify('录音不足 3 秒，未保存'); return; }
        const meta = {...song, id:crypto.randomUUID(), created, offset:session.position,
          duration:decoded.duration, delay:session.delay, rate:session.rate};
        saveTake(meta, voice).then(() => notify('已保存到「我的录音」','recording-saved'))
          .catch(() => notify('录音保存失败，请检查浏览器存储空间'));
        prepare(session, decoded);
      };
      recorder.start(1000);
      capture = session;
      return timing;
    } catch { notify('无法录制试听音频'); }
  }
  function finish(keep) {
    if (!capture) return;
    const session = capture;
    capture = null;
    session.keep = keep;
    if (session.recorder.state !== 'inactive') session.recorder.stop();
  }
  async function prepare(session, voice) {
    if (session.version !== version) return;
      raw.disabled = enhanced.disabled = true;
    status.textContent = '正在生成人声试听';
    const controller = new AbortController();
    pending = controller;
    try {
      const decoder = new OfflineAudioContext(2, 1, 44100);
      const backing = await fetch(session.url,{signal:controller.signal}).then(response=>{
          if(!response.ok)throw Error('伴奏读取失败');
          return response.arrayBuffer();
        }).then(data=>decoder.decodeAudioData(data));
      if(session.version!==version)return;
      recording = {voice, backing, session};
      await refresh();
    } catch {
      if(session.version===version)status.textContent='试听生成失败，请重新跟唱';
    } finally {
      if(pending===controller)pending=null;
    }
  }
  async function refresh() {
    if (!recording) return;
    const {voice, backing, session} = recording;
    const request = ++revision;
    setPlaybackAvailability(false);
    status.textContent = '正在更新试听';
    try {
      const rendered = await renderComparison(voice,backing,session.position,session.rate,session.delay,effects());
      if(session.version!==version || request!==revision)return;
      buffers = rendered;
      setPlaybackAvailability(true);
      status.textContent = '';
      if(mode===1)await play(1);
    } catch {
      if(session.version===version && request===revision)status.textContent='试听生成失败';
    }
  }
  settings.addEventListener('change',event=>{
    if(event.target.matches('input[type=range]'))refresh();
  });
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
  function holdCapture() {
    if (capture?.recorder.state === 'recording') capture.recorder.pause();
  }
  audio.addEventListener('pause',holdCapture);
  audio.addEventListener('waiting',holdCapture);
  audio.addEventListener('playing',()=>{
    if (capture?.recorder.state === 'paused' && !audio.paused && !audio.seeking) capture.recorder.resume();
  });
  return {start,finish,clear,refresh};
}
