'use strict';

const byId = id => document.getElementById(id);
const form = byId('correction');
const voice = byId('voice');
const reference = byId('reference');
const offset = byId('offset');
const start = byId('start');
const cancel = byId('cancel');
const progress = byId('progress');
const status = byId('status');
const original = byId('original');
const corrected = byId('corrected');
const download = byId('download');
const player = byId('player');
const reportFrame = byId('test-results');
const api = '/dev-local/diff-pitcher';
const headers = {'X-Karaoke-Diff-Pitcher': '1'};
let originalUrl = '';
let correctedUrl = '';
let trackChange = null;
let reportObserver;

function fitReport() {
  const reportBody = reportFrame.contentDocument?.body;
  if (!reportBody) return;
  reportObserver?.disconnect();
  const resize = () => { reportFrame.style.height = `${reportBody.offsetHeight}px`; };
  reportObserver = new ResizeObserver(resize);
  reportObserver.observe(reportBody);
  resize();
}
reportFrame.addEventListener('load', fitReport);
if (reportFrame.contentDocument?.readyState === 'complete') fitReport();

function selectTrack(useCorrected, preservePosition = true) {
  const url = useCorrected ? correctedUrl : originalUrl;
  const time = preservePosition ? player.currentTime : 0;
  const playing = preservePosition && !player.paused;
  if (trackChange) player.removeEventListener('loadedmetadata', trackChange);
  original.setAttribute('aria-pressed', String(!useCorrected));
  corrected.setAttribute('aria-pressed', String(useCorrected));
  if (!url) {
    player.removeAttribute('src');
    player.load();
    return;
  }
  trackChange = () => {
    player.currentTime = Math.min(time, player.duration);
    if (playing) player.play().catch(() => {});
  };
  player.addEventListener('loadedmetadata', trackChange, {once: true});
  player.src = url;
}

function clearResult() {
  if (correctedUrl) {
    if (corrected.getAttribute('aria-pressed') === 'true') selectTrack(false);
    URL.revokeObjectURL(correctedUrl);
  }
  correctedUrl = '';
  corrected.disabled = true;
  download.hidden = true;
  download.removeAttribute('href');
}

voice.addEventListener('change', () => {
  clearResult();
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalUrl = voice.files.length ? URL.createObjectURL(voice.files[0]) : '';
  original.disabled = !originalUrl;
  selectTrack(false, false);
  status.textContent = '';
});
for (const input of [reference, offset]) input.addEventListener('change', () => {
  clearResult();
  status.textContent = '';
});
original.onclick = () => selectTrack(false);
corrected.onclick = () => selectTrack(true);

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (start.disabled) return;
  const input = voice.files[0];
  const guide = reference.files[0];
  if ([input, guide].some(file => !file?.size || file.size > 32 * 1024 * 1024)) {
    status.textContent = '请选择两个有效的音频文件，每个文件不超过 32 MiB。';
    return;
  }
  clearResult();
  for (const control of [start, voice, reference, offset]) control.disabled = true;
  progress.hidden = false;
  progress.removeAttribute('value');
  cancel.hidden = false;
  cancel.disabled = true;
  status.textContent = '正在读取音频和加载模型…';
  const id = crypto.randomUUID();
  const polling = new AbortController();
  let active = true;
  let cancelling = false;
  let pollTimer;

  async function poll() {
    try {
      const response = await fetch(api + '/progress/' + id, {signal: polling.signal});
      if (!response.ok || !active || cancelling) return;
      const data = await response.json();
      if (!active || cancelling) return;
      cancel.disabled = false;
      if (data.total && data.processed > 0) {
        const percent = Math.min(99, Math.floor(100 * data.processed / data.total));
        progress.value = percent;
        status.textContent = `正在修音… ${percent}%`;
      }
    } catch {
      // 处理请求单独报告错误和完成状态。
    } finally {
      if (active && !cancelling) pollTimer = setTimeout(poll, 800);
    }
  }

  cancel.onclick = async () => {
    cancelling = true;
    cancel.disabled = true;
    status.textContent = '正在停止修音…';
    try {
      const response = await fetch(api + '/cancel/' + id, {method: 'POST', headers});
      if (response.status !== 204 && response.status !== 404) throw Error();
    } catch {
      if (!active) return;
      cancelling = false;
      status.textContent = '暂时无法取消，修音仍在运行。';
      clearTimeout(pollTimer);
      void poll();
    }
  };

  try {
    const result = fetch(api, {
      method: 'POST',
      headers: {
        ...headers,
        'X-Karaoke-Job': id,
        'X-Karaoke-Reference-Bytes': String(guide.size),
        'X-Karaoke-Offset': offset.value || '0',
      },
      body: new Blob([input, guide]),
    });
    pollTimer = setTimeout(poll, 350);
    const response = await result;
    if (response.status === 204) {
      status.textContent = '修音已取消。';
      return;
    }
    if (!response.ok) {
      const errors = {
        400: '音频文件或参考起点无效。',
        409: '本机正在处理另一条录音，稍后可重试。',
        422: '无法处理这段音频。请检查格式、录音时长和参考起点。',
      };
      throw new Error(errors[response.status] || '本机修音失败，请检查模型和开发服务日志。');
    }
    correctedUrl = URL.createObjectURL(await response.blob());
    corrected.disabled = false;
    download.href = correctedUrl;
    download.download = (input.name.replace(/\.[^.]+$/, '') || '录音') + '-修音.wav';
    download.hidden = false;
    status.textContent = '修音完成。可切换到修音版，沿用当前播放位置试听。';
  } catch (error) {
    status.textContent = error instanceof TypeError ? '无法连接本机修音服务。' : error.message;
  } finally {
    active = false;
    clearTimeout(pollTimer);
    polling.abort();
    cancel.onclick = null;
    cancel.hidden = true;
    progress.hidden = true;
    for (const control of [start, voice, reference, offset]) control.disabled = false;
  }
});
