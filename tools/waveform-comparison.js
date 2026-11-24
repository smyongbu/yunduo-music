import WaveSurfer from 'wavesurfer.js';
import Peaks from 'peaks.js';

const audio = document.querySelector('audio');
const status = document.querySelector('#status');
const reference = document.querySelector('#bbc');
const cursor = document.querySelector('#cursor');
const context = new AudioContext();

async function initialize() {
  const response = await fetch('waveform/clip.wav');
  if (!response.ok) throw Error('找不到对比音频');
  const decoded = await context.decodeAudioData(await response.arrayBuffer());
  const duration = decoded.duration;
  const wave = WaveSurfer.create({
    container: '#wavesurfer', media: audio, height: 96, interact: false,
    waveColor: '#aaa9c4', progressColor: '#a59aff', barWidth: 3, barGap: 2, barRadius: 2,
  });
  await Promise.all([
    wave.load(audio.src, [decoded.getChannelData(0)], duration),
    new Promise((resolve, reject) => {
      Peaks.init({
        overview: {container: document.querySelector('#peaks'), waveformColor: '#aaa9c4',
          playedWaveformColor: '#a59aff', showAxisLabels: false, enableSeek: false},
        mediaElement: audio,
        webAudio: {audioContext: context, audioBuffer: decoded},
      }, (error, instance) => error ? reject(error) : resolve(instance));
    }),
    reference.decode(),
  ]);
  function updateCursor() {
    cursor.style.left = 100 * audio.currentTime / duration + '%';
    if (!audio.paused) requestAnimationFrame(updateCursor);
  }
  audio.addEventListener('play', updateCursor);
  audio.addEventListener('seeked', () => {
    cursor.style.left = 100 * audio.currentTime / duration + '%';
  });
  status.textContent = '《晴天》分离人声 · 01:30–01:36 · 三条波形共用一个播放器';
}
initialize().catch(error => {
  status.textContent = '波形加载失败。' + error.message;
});
