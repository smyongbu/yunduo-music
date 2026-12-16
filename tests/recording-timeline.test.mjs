import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';

const chrome = [
  process.env.CHROME_PATH,
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(path => path && existsSync(path));

test('歌词改字跟随原句，剪辑及混音后重新换算播放时间', async () => {
  const {recordingTiming} = await import('../web/app/recording-timing.js');
  const {sourceLyricCues,mergeLyricEdits,collectLyricEdits,legacyLyricEdits,completedLyricCues} =
    await import('../web/app/recording-lyrics.js');
  const timeline = recordingTiming({offset:2,rate:1.25,delay:.25});
  const source = sourceLyricCues({shift:.125,lines:[
    {time:2.375,text:'第一句'}, {time:3.375,text:'第二句'}, {time:4.375,text:'第三句'}
  ]},timeline);
  const [first,second,third] = source;
  const original = {start:second.time,end:3};
  const imported = legacyLyricEdits('改过的第二句\n第三句',original,source);
  assert.equal(imported[0].time,second.time);
  const edits = collectLyricEdits([
    {time:second.time,text:'新第二句'},
    {time:second.time,text:'分行'},
    {time:third.time,text:''}
  ],original.start);
  const merged = mergeLyricEdits(source,edits);
  assert.equal(merged[0].text,first.text);
  const recut = completedLyricCues(merged,{start:1.6,end:3.5});
  assert.equal(recut[0].time,0);
  assert.equal(recut[0].text,'新第二句\n分行');
  assert.equal(recut[1].text,'');
  assert.ok(Math.abs(recut[1].time-.65)<.001);
  const mixed = completedLyricCues(merged,{start:.9,end:2.9},time => timeline.songTime(time)-2-.3);
  assert.ok(Math.abs(mixed[1].time-.3)<.001);
  assert.equal(mixed[1].text,'新第二句\n分行');
  assert.equal(completedLyricCues(merged,{start:2.4,end:3.5}).length,0);
});

test('导出写入毫秒级同步歌词和纯文本备份', async () => {
  const {waveTags} = await import('../web/app/work-export.js');
  const tags = Buffer.from(await waveTags({
    lyrics:'手改第一句\n最后一句',
    lyricCues:[{time:0,text:'手改第一句'},{time:.65,text:''},{time:1.45,text:'最后一句'}]
  }));
  const frame = tags.indexOf('SYLT');
  assert.ok(frame>=0 && tags.includes('[00:00.650]\n[00:01.450]最后一句'));
  let position=frame+17;
  const expected = [[0,'手改第一句'],[650,'\n'],[1450,'\n最后一句']];
  for (const [time,text] of expected) {
    const end=tags.indexOf(0,position);
    assert.equal(tags.toString('utf8',position,end),text);
    assert.equal(tags.readUInt32BE(end+1),time);
    position=end+5;
  }
  assert.ok(tags.includes('UNSYNCEDLYRICS'));
  const legacy = Buffer.from(await waveTags({lyrics:'只保存过歌词文字'}));
  assert.ok(legacy.includes('USLT') && !legacy.includes('SYLT'));
});

test('人声降噪减弱停顿底噪，保留正常音量的歌声频段',async () => {
  const {VocalFilter} = await import('../web/app/vocal-filter.js');
  const data = Float32Array.from({length:44100},(_,i) =>
    Math.sin(2*Math.PI*440*i/44100)*(i<22050 ? .002 : .1));
  const before = data.slice();
  const filter = new VocalFilter(44100);
  for (let i=0;i<data.length;i+=128) filter.process([data],[data],i,Math.min(data.length,i+128));
  const energy = range => range.reduce((sum,x)=>sum+x*x,0);
  assert.ok(energy(data.slice(0,22050)) < .04*energy(before.slice(0,22050)));
  assert.ok(energy(data.slice(23000)) > .90*energy(before.slice(23000)));
});

async function verifyTimeline(recordingPlayer) {
  const expect = (condition, message) => { if (!condition) throw new Error(message); };
  const near = (actual, expected, tolerance, label) =>
    expect(Math.abs(actual - expected) <= tolerance, label + '：' + actual + '，预期 ' + expected);
  async function waitFor(predicate, label) {
    const until = performance.now() + 4000;
    while (!predicate()) {
      expect(performance.now() < until, '等待超时：' + label);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  function pulseTrack(duration, starts, width, pitch) {
    const sampleRate = 8000;
    const samples = Math.round(sampleRate * duration);
    const wav = new DataView(new ArrayBuffer(44 + 2 * samples));
    const fourCC = (at, text) => [...text].forEach((ch, i) => wav.setUint8(at + i, ch.charCodeAt(0)));
    fourCC(0, 'RIFF');
    wav.setUint32(4, wav.byteLength - 8, true);
    fourCC(8, 'WAVE');
    fourCC(12, 'fmt ');
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, sampleRate, true);
    wav.setUint32(28, sampleRate * 2, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    fourCC(36, 'data');
    wav.setUint32(40, 2 * samples, true);
    for (const start of starts) {
      for (let i = 0; i < width * sampleRate; i++) {
        const envelope = Math.sin(Math.PI * i / (width * sampleRate)) ** 2;
        const sample = 24000 * envelope * Math.sin(2 * Math.PI * pitch * i / sampleRate);
        wav.setInt16(44 + 2 * (Math.round(start * sampleRate) + i), sample, true);
      }
    }
    return new Blob([wav.buffer], {type:'audio/wav'});
  }

  // 原唱 2.5 / 3.5 / 4.5 / 5.5 秒对应录音 0.65 / 1.45 / 2.25 / 3.05 秒。
  // 歌词文件另有 125 毫秒偏移。独立写出三组时间，避免用待测换算生成预期值。
  const songBeats = [2.5, 3.5, 4.5, 5.5];
  const voiceBeats = [.65, 1.45, 2.25, 3.05];
  const lyricBeats = [2.375, 3.375, 4.375, 5.375];
  const lines = lyricBeats.map((time, i) => ({
    time, text:'第' + (i + 1) + '拍',
    words:[{time, text:'第'}, {time:time+.125, text:(i + 1) + '拍'}]
  }));
  const root = document.querySelector('#player');
  let editor;
  const player = recordingPlayer(root, pulseTrack(4, voiceBeats, .2, 300), 4, {
    clock:seconds => '00:' + String(seconds).padStart(2, '0'),
    icon:() => document.createElement('i'),
    beforePlay:() => {},
    notify:message => { throw new Error(message); },
    openClipEditor:panel => { editor = panel; root.after(panel); },
    getLyrics:() => ({lines, shift:.125, recordingTime:false, songDuration:7}),
    populateLyricRow(row, cue) {
      row.dataset.time = cue.time;
      row.textContent = cue.text;
    },
    paintLyricProgress(row, time) { row.dataset.clock = time; },
    reference:pulseTrack(7, songBeats, .25, 400),
    backing:pulseTrack(7, songBeats, .25, 500),
    trim:{start:1.45, end:3.05},
    offset:2, rate:1.25, delay:.25
  });
  const [voice, reference, backing] = root.querySelectorAll('audio');
  const progress = root.querySelector('.take-position input');
  const play = root.querySelector('.take-play');
  const current = () => root.querySelector('.take-listen-lyrics .current');
  const seek = time => {
    progress.value = time;
    progress.dispatchEvent(new Event('input'));
  };
  const settled = () => [voice, reference, backing].every(audio => audio.readyState >= 1 && !audio.seeking);
  try {
    player.refreshLyrics();
    await waitFor(settled, '音轨载入');
    const toggle = root.querySelector('.take-denoise');
    expect(!player.isDenoised(),'降噪默认关闭');
    await toggle.onclick();
    expect(player.isDenoised() && toggle.getAttribute('aria-checked')==='true','打开人声降噪');
    root.querySelector('.take-voices button:nth-child(3)').click();
    root.querySelector('.take-channels > button').click();
    await waitFor(settled, '原唱和伴奏载入');
    near(voice.currentTime, 1.45, .005, '重开选段从起点试听');
    near(reference.playbackRate, 1.25, 0, '原唱倍速');
    near(backing.playbackRate, 1.25, 0, '伴奏倍速');
    near(reference.currentTime, 3.5, .005, '原唱选段起点');
    near(backing.currentTime, 3.5, .005, '伴奏选段起点');
    near(+current()?.dataset.time, 3.375, .0001, '选段起点歌词');

    seek(2.35);
    await waitFor(settled, '拖动至第三拍');
    near(voice.currentTime, 2.35, .005, '录音试听位置');
    near(reference.currentTime, 4.625, .005, '原唱试听位置');
    near(backing.currentTime, 4.625, .005, '伴奏试听位置');
    near(+current()?.dataset.time, 4.375, .0001, '当前歌词时间');
    near(+current()?.dataset.clock, 4.5, .0001, '传给逐字高亮的时间');

    const waveforms = Array.from(root.querySelectorAll('canvas'));
    function pulsePeak(canvas) {
      const center = canvas.width / 2;
      const firstX = center - 30;
      const {data} = canvas.getContext('2d').getImageData(firstX, 0, 60, canvas.height - 3);
      for (let y = 0; y < canvas.height - 3; ++y) {
        for (let x = 0; x < 60; ++x) {
          if (data[(y * 60 + x) * 4 + 3] > 100) return firstX + x;
        }
      }
      return -1;
    }
    await waitFor(() => waveforms.every(canvas => pulsePeak(canvas) >= 0), '音轨波形解码');
    const [voicePeak, referencePeak] = waveforms.map(pulsePeak);
    near(voicePeak, 480, 18, '录音波峰在播放头附近');
    near(referencePeak, voicePeak, 8, '原唱和录音波峰最多相差一格 50 毫秒');

    seek(2.0);
    await waitFor(settled, '回拖到第二拍');
    near(+current()?.dataset.time, 3.375, .0001, '回拖歌词');
    play.click();
    await waitFor(() => !reference.paused && !backing.paused && voice.currentTime > 2.35, '三路持续播放');
    near(reference.currentTime, 2 + (voice.currentTime - .25) * 1.25, .12, '播放中的原唱时钟');
    near(backing.currentTime, reference.currentTime, .12, '播放中的伴奏时钟');
    await waitFor(() => voice.paused && !voice.seeking, '到选段终点停下');
    near(voice.currentTime, 3.05, .005, '选段终点');

    root.querySelector('.clip-controls').click();
    editor.querySelector('.clip-lyrics [data-time="4.375"]').click();
    const trim = player.getTrim();
    near(trim.start, 2.25, .0001, '按第三拍歌词裁剪起点');
    near(trim.end, 3.05, .0001, '按第四拍歌词裁剪终点');
    await toggle.onclick();
    expect(!player.isDenoised(),'关闭人声降噪');
    await waitFor(settled, '歌词剪辑跳转');
    near(voice.currentTime, 2.25, .005, '按歌词选句试听位置');
    near(reference.currentTime, 4.5, .005, '选句后原唱时间');

    // 该时间戳经过选句定位的两次浮点换算，可能回到略早于句首的位置。
    editor.remove();
    lines.splice(2, 0, {time:3.876, text:'分拍'});
    player.refreshLyrics();
    root.querySelector('.clip-controls').click();
    editor.querySelector('.clip-lyrics [data-time="3.876"]').click();
    near(+current()?.dataset.time, 3.876, .0001, '选中小数时间戳时立即显示该句');
    await waitFor(settled, '分拍歌词剪辑跳转');
    near(voice.currentTime, 1.8508, .005, '分拍选句的录音位置');
    near(+current()?.dataset.time, 3.876, .0001, '分拍选句定位完成后的歌词');
  } finally {
    player.dispose();
    editor?.remove();
  }

  // 麦克风延迟大于从开头跳过的时间时，原唱和伴奏的文件尚未进入可播放区间。
  const delayed = recordingPlayer(root, pulseTrack(2, [.5075, 1.0075, 1.5075], .08, 300), 2, {
    clock:String,
    icon:() => document.createElement('i'),
    beforePlay:() => {},
    notify:message => { throw new Error(message); },
    reference:pulseTrack(2, [.2, .6, 1], .064, 400),
    backing:pulseTrack(2, [.2, .6, 1], .064, 500),
    offset:.05, rate:.8, delay:.32
  });
  try {
    const [raw, singer, accompaniment] = root.querySelectorAll('audio');
    await waitFor(() => singer.readyState >= 1 && accompaniment.readyState >= 1, '慢速音轨载入');
    root.querySelector('.take-voices button:nth-child(3)').click();
    root.querySelector('.take-channels > button').click();
    root.querySelector('.take-play').click();
    await waitFor(() => !raw.paused, '原声开始播放');
    expect(singer.paused && accompaniment.paused, '原曲坐标为负时，原唱和伴奏须等待');
    const bar = root.querySelector('.take-position input');
    bar.value = .6;
    bar.dispatchEvent(new Event('input'));
    await waitFor(() => !singer.paused && !accompaniment.paused && !raw.seeking, '越过零点后原唱和伴奏启动');
    near(singer.playbackRate, .8, 0, '载入及跳转后原唱倍速');
    near(accompaniment.playbackRate, .8, 0, '载入及跳转后伴奏倍速');
    near(singer.currentTime, .05 + (raw.currentTime - .32) * .8, .12, '跨零点后的原唱时钟');
    near(accompaniment.currentTime, singer.currentTime, .12, '跨零点后的伴奏时钟');
    bar.value = .08;
    bar.dispatchEvent(new Event('input'));
    expect(singer.paused && accompaniment.paused, '回拖到原曲开头之前要立即暂停副轨');
  } finally {
    delayed.dispose();
  }

  const demo = pulseTrack(3, [.4, 1.5], .1, 300);
  let correctionOpened = false;
  const mixer = recordingPlayer(root, demo, 3, {
    clock:String, icon:() => document.createElement('i'),
    reference:demo, backing:demo, openCorrection:() => { correctionOpened = true; }
  });
  try {
    const [raw, tuned, original] = root.querySelectorAll('.take-voices button');
    const backingSwitch = root.querySelector('.take-channels > button');
    const panel = root.querySelector('.take-voice-volume');
    const level = panel.querySelector('input');
    const adjust = value => {
      level.value = value;
      level.dispatchEvent(new Event('input'));
    };
    const check = (label, max, value) => {
      expect(!panel.hidden && panel.querySelector('label').textContent === label + '音量', '显示对应人声音量');
      expect(+level.min === (label === '修音' ? 50 : 0), label + '的最低音量');
      expect(+level.max === max && +level.value === value, label + '的范围和独立音量');
      expect(panel.querySelector('output').value === value + '%', '实时显示百分比');
    };
    tuned.click();
    expect(correctionOpened && panel.hidden, '未生成时打开修音窗口');
    mixer.setCorrection(demo);
    correctionOpened = false;
    mixer.setCorrecting(true,37);
    expect(tuned.querySelector('small').textContent === '37%','底部显示重新修音进度');
    tuned.click();
    expect(correctionOpened && panel.hidden,'重新修音中点修音可恢复进度窗口');
    mixer.setCorrecting(false);
    expect(!tuned.hasAttribute('aria-haspopup') && !tuned.querySelector('small').textContent,'完成后恢复试听');
    raw.click();
    check('原声',200,100);
    adjust(150);
    backingSwitch.click();
    tuned.click();
    check('修音',200,100);
    adjust(0);
    check('修音',200,50);
    expect(level.style.getPropertyValue('--played') === '0%', '修音最低音量对应滑杆起点');
    adjust(220);
    check('修音',200,200);
    expect(level.style.getPropertyValue('--played') === '100%', '修音最高音量对应滑杆终点');
    original.click();
    adjust(150);
    check('原唱',100,100);
    const edit = mixer.getVocalEdit();
    expect(edit.kind==='tuned' && edit.gain===2,'对比原唱时仍导出已调音量的修音清唱');
    adjust(33);
    const [dry, singer, music] = root.querySelectorAll('audio');
    near(singer.volume,.33,.001,'原唱音量');
    near(music.volume,.45,.001,'伴奏音量保持不变');
    raw.click();
    check('原声',200,150);
    near(dry.volume,1,0,'播放前媒体元素不超出上限');
    tuned.click();
    check('修音',200,200);
    tuned.click();
    expect(panel.hidden, '再点当前人声收起音量');
    original.click();
    check('原唱',100,33);
    expect(mixer.closeVoiceVolume() && !mixer.closeVoiceVolume(), '返回时只收起一次');
  } finally {
    mixer.dispose();
  }
}

test('录音、原唱与逐字歌词在同一拍对齐', {skip:!chrome && '需要安装 Chrome 或设置 CHROME_PATH', timeout:30000}, async () => {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, 'recording-timeline-'));
  const modules = new Set(['recording-player', 'recording-timing', 'sing-rhythm', 'vocal-filter']);
  let respond;
  const finished = new Promise(resolve => { respond = resolve; });
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/result') {
      let message = '';
      for await (const chunk of req) message += chunk;
      res.end();
      respond(message);
    } else if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><div id="phoneApp"><section id="player"></section></div>
        <script type="module">
          try {
            const { recordingPlayer } = await import('/recording-player.js');
            await (${verifyTimeline.toString()})(recordingPlayer);
            await fetch('/result', {method:'POST', body:'通过'});
          } catch (error) {
            await fetch('/result', {method:'POST', body:error.stack});
          }
        </script>`);
    } else {
      const module = req.url.match(/^\/([a-z-]+)\.js$/)?.[1];
      if (!modules.has(module)) { res.writeHead(404).end(); return; }
      try {
        const script = await readFile(new URL('../web/app/' + module + '.js', import.meta.url));
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(script);
      } catch {
        res.writeHead(404).end();
      }
    }
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const browser = spawn(chrome, [
    '--headless', '--disable-gpu', '--disable-software-rasterizer', '--mute-audio',
    '--no-first-run', '--autoplay-policy=no-user-gesture-required',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port
  ], {stdio:'ignore', windowsHide:true});
  const exited = new Promise((resolve, reject) => {
    browser.once('exit', resolve);
    browser.once('error', reject);
  });
  let timer;
  try {
    const result = await Promise.race([
      finished,
      exited.then(code => { throw new Error('无头 Chrome 提前退出：' + code); }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('录音试听页面未返回测试结果')), 24000);
      })
    ]);
    assert.equal(result, '通过');
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    browser.kill();
    await exited.catch(() => {});
    const resolvedProfile = await realpath(profile);
    if (dirname(resolvedProfile) === temp && resolvedProfile === profile) {
      await rm(profile, {recursive:true, force:true, maxRetries:5}).catch(() => {});
    }
  }
});
