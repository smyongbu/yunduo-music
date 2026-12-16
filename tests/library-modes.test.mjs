import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, extname, join} from 'node:path';
import test from 'node:test';

const chrome = [
  process.env.CHROME_PATH,
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(path => path && existsSync(path));

// 模拟 WebView 启动阶段。此时原生端允许 reply，但可能还未发送 library 事件。
function installBridge() {
  const cover = document.createElement('canvas');
  cover.width = cover.height = 8;
  const ctx = cover.getContext('2d');
  ctx.fillStyle = 'red';
  ctx.fillRect(0,0,8,4);
  ctx.fillStyle = 'blue';
  ctx.fillRect(0,4,8,4);
  const local = {id:'11', title:'本地歌曲', accompaniment:{status:'ready'}};
  const songs = [
    {id:'remote-12', sourceId:'-12', title:'云端待准备', accompaniment:{status:'missing'}},
    {id:'remote-13', sourceId:'-13', title:'云端已就绪', accompaniment:{status:'ready'}}
  ];
  const replies = {
    library:{songs:[local], playlists:[], history:[]}, queue:[local],
    webSettings:{}, playbackSettings:{显示云端歌曲:true}, playbackOptions:{},
    navidromeState:{address:'https://music.invalid'},
    navidromeDownloads:{songs:[{id:'remote-13'}]},
    recordings:[
      {id:'has-model', title:'有模型', songId:'11', created:2, duration:2, sourceLyrics:[{time:.25,text:'第一句'},{time:.75,text:'第二句'},{time:1.6,text:'第三句'}], referenceAvailable:true, pitcherInstalled:true, backingAvailable:true, noteScore:{score:7}, sourceCover:cover.toDataURL()},
      {id:'missing-model', title:'缺模型', songId:'11', created:1, duration:2, referenceAvailable:true, pitcherInstalled:false}
    ]
  };
  localStorage.setItem('karaoke-player-v1', JSON.stringify({karaoke:true}));
  localStorage.setItem('sing-delay-ms','230');
  window.MusicHost = {
    calls:[],
    request(raw) {
      const {id, action, args} = JSON.parse(raw);
      this.calls.push({action, args});
      if (action === 'recordCorrect') {
        this.correcting = id;
        return;
      }
      if (action === 'recordCancel') {
        setTimeout(() => window.NativeMusic.receive('reply', {id:this.correcting,ok:false,error:'已取消修音'}), 10);
      }
      const take = replies.recordings.find(row => row.id === args?.id);
      if (action === 'recordMix') {
        take.mixSettings = {voiceGain:args.voiceGain,musicGain:args.musicGain,offsetMs:args.offsetMs};
        take.mixed = true;
      }
      if (action === 'recordWork') take.work = args.work;
      if (action === 'recordPublish') {
        if (this.failNextPublish) {
          this.failNextPublish = false;
          setTimeout(() => window.NativeMusic.receive('reply',{id,ok:false,error:'模拟作品写入失败'}),0);
          return;
        }
        replies.recordings.unshift({id:'published',completedFile:args.name,
          title:args.work.title,work:args.work,duration:2,created:3});
      }
      const data = action === 'recordPublish' ? 'published' : action === 'navidromeSongPage'
        ? {songs:args.home ? songs : songs.map(({id, title}) => ({id, title}))}
        : replies[action] ?? true;
      setTimeout(() => window.NativeMusic.receive('reply', {id, ok:true, data}), 0);
    }
  };
}

async function checkLibrary() {
  const expect = (value, label) => { if (!value) throw Error(label); };
  const wait = async (predicate, label) => {
    const until = performance.now() + 4000;
    while (!predicate()) {
      expect(performance.now() < until, '等待超时，' + label);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const row = title => [...document.querySelectorAll('#libraryList .library-song')]
    .find(el => el.querySelector('h3')?.textContent === title);
  const call = action => window.MusicHost.calls.find(item => item.action === action)?.args;
  const toggle = document.querySelector('#karaokeModeToggle');
  await wait(() => row('云端待准备') && row('云端已就绪'), '云端歌曲应显示');
  await wait(() => row('本地歌曲'), '收到曲库查询回复后本地歌曲应显示');
  await wait(() => row('云端已就绪').querySelector('.cloud-song-source')?.textContent === '已下载', '应用服务端 ID 匹配下载记录');
  expect(row('云端待准备').querySelector('.cloud-song-source')?.textContent === '云端', '未下载的歌曲保留云端标记');
  const checkPage = async (page, control) => {
    const panel = document.querySelector(page);
    await Promise.all(panel.getAnimations().map(animation => animation.finished));
    for (const inset of [0,48,24]) {
      window.NativeMusic.receive('navigationBottom', inset * devicePixelRatio);
      expect(Math.abs(panel.getBoundingClientRect().bottom - innerHeight) < 1, page + ' 背景应铺到屏幕底边');
      const rect = document.querySelector(control).getBoundingClientRect();
      expect(rect.height > 0 && rect.bottom <= innerHeight - inset + 1, control + ' 应避开系统导航栏');
    }
  };
  await checkPage('#phoneApp', '#miniPlayer');
  for (const [title, command] of [['本地歌曲','开始K歌'], ['云端待准备','演唱素材准备'], ['云端已就绪','开始K歌']]) {
    const menu = row(title).querySelector('.song-more');
    expect(menu?.offsetWidth >= 48 && menu.offsetHeight >= 48, title + '的三点菜单缺失或难以点按');
    menu.click();
    const panel = document.querySelector('#musicTools[open]');
    expect(panel?.querySelector('#toolTitle').textContent === title, '菜单应针对当前歌曲');
    expect(panel.querySelector('#toolBody button')?.textContent === command, title + '的首项应为' + command);
    if (title === '云端待准备') {
      expect(!panel.textContent.includes('设为铃声'), '云端菜单不能提供仅限本地文件的操作');
      panel.querySelector('#toolBody button').click();
      await wait(() => call('separationStart'), '从云端歌曲菜单准备演唱');
    } else panel.close();
  }
  expect(call('separationStart').id === '-12' && !call('navidromePlay'), '准备时应传原生曲目 ID，不能播放原曲');
  toggle.click();
  await wait(() => toggle.getAttribute('aria-checked') === 'false', '切换到听歌');
  row('云端待准备').querySelector('.library-song-head').click();
  await wait(() => call('navidromePlay'), '听歌模式应串流播放');
  expect(call('navidromePlay').id === 'remote-12', '串流应传服务端曲目 ID');
  window.NativeMusic.receive('state', {song:{id:'remote-12',title:'云端待准备'}, mode:1, position:0, duration:30});
  document.querySelector('#miniOpen').click();
  await checkPage('#musicPage', '.music-transport');
  document.querySelector('#musicQueue').click();
  await wait(() => document.querySelector('.queue-tracks'), '打开播放队列');
  await checkPage('#musicTools', '.queue-tracks');
  document.querySelector('#musicTools').close();
  document.querySelector('#musicBack').click();
  toggle.click();
  await wait(() => toggle.getAttribute('aria-checked') === 'true', '切回 K 歌');
  row('云端已就绪').querySelector('.library-song-head').click();
  await wait(() => call('separationPlay'), '伴奏就绪后应开始演唱');
  expect(call('separationPlay').id === '-13', '演唱应传就绪歌曲的原生 ID');
  await wait(() => !document.querySelector('#homePage').hidden, '打开演唱页');
  await checkPage('#homePage', '.playback-bar');
  document.querySelector('#homePage button[aria-label="演唱设置"]').click();
  const settings = document.querySelector('#musicTools[data-title="演唱设置"][open]');
  expect(settings?.querySelector('select[aria-label="音准显示样式"]'), '演唱设置应保留音准样式');
  expect(!settings.querySelector('input[type="number"], input[type="range"]'), '演唱设置应移除延迟数字框和滑杆');
  expect(!call('karaokeDelay'), '启动时不应再次应用旧版保存的校准值');
  settings.querySelector('#toolClose').click();
  expect(!settings.open, '可正常关闭演唱设置');
  const queue = call('separationPlay').queue;
  expect(queue.length === 2 && queue.includes('11') && queue.includes('-13'), '演唱队列只应包含已就绪的本地和云端歌曲');
  window.NativeMusic.back();
}

async function checkLibraryCoverRefresh() {
  const receive = window.NativeMusic.receive;
  const row = () => document.querySelector('#libraryList [data-song-id="11"]');
  const image = () => row()?.querySelector('.mini-cover img');
  const wait = async (predicate, label) => {
    const end = performance.now() + 2000;
    while (!predicate()) {
      if (performance.now() > end) throw Error(label);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  await wait(row, '曲库应已加载');
  const canvas = document.createElement('canvas');
  const song = {id:'11', title:'本地歌曲', cover:canvas.toDataURL(), accompaniment:{status:'ready'}};
  receive('library', {songs:[song], playlists:[], history:[]});
  await wait(() => image()?.naturalWidth, '封面应已加载');
  const loadedCover = image();
  const state = {song, mode:1, position:0};
  for (const progress of [.1,.2,.3]) {
    receive('state', {...state, separation:{revision:1, queue:[],
      task:{songId:'11',status:'generating',progress}}});
    if (image() !== loadedCover || !image().naturalWidth) throw Error('伴奏准备进度刷新替换了曲库封面');
    if (!row()?.querySelector('.library-info p')?.textContent.includes(Math.round(progress*100)+'%')) {
      throw Error('保留封面时应继续更新曲库里的伴奏进度');
    }
  }
  receive('library', {songs:[{...song, title:'已刷新歌曲'}], playlists:[], history:[]});
  if (row()?.querySelector('h3')?.textContent !== '已刷新歌曲' || image() !== loadedCover) {
    throw Error('曲库刷新应更新歌名并保留已加载的封面');
  }
  receive('library', {songs:[{...song, cover:'', title:song.title}], playlists:[], history:[]});
  if (image() || !row()?.querySelector('.mini-cover use[href$="#note"]')) {
    throw Error('封面来源改变时应更新占位图');
  }
  receive('library', {songs:[song], playlists:[], history:[]});
  await wait(() => image()?.naturalWidth, '封面来源恢复后应重新加载');
}

async function checkRecordingTabTransition() {
  const find = async selector => {
    const end = performance.now()+2500;
    while (!document.querySelector(selector)) {
      if (performance.now()>end) throw Error('未找到 '+selector);
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    return document.querySelector(selector);
  };
  (await find('#libraryMenu')).click();
  [...(await find('#libraryDrawer')).querySelectorAll('button')]
    .find(button=>button.textContent==='我的录音').click();
  (await find('[data-take="has-model"]')).click();
  const nav=await find('.take-editor-nav');
  const dialog=nav.closest('dialog');
  await Promise.all(dialog.getAnimations().map(animation=>animation.finished));
  const [audio,info]=nav.querySelectorAll('button');
  const indicator=nav.querySelector('.take-editor-indicator');
  const sound=dialog.querySelector('.take-sound-page');
  const details=dialog.querySelector('.take-info-page');
  const anchors=[dialog,dialog.querySelector('#toolTitle'),nav];
  const positions=()=>anchors.map(element=>element.getBoundingClientRect().top);
  const fixed=positions();
  const expect=(value,message)=>{if(!value)throw Error(message);};
  const stable=()=>expect(positions().every((top,index)=>Math.abs(top-fixed[index])<1),
    '切换时弹窗顶边、标题和按钮应保持原位');
  const left=element=>element.getBoundingClientRect().left;
  const start=left(indicator);
  const soundLeft=left(sound);

  info.click();
  const highlight=indicator.getAnimations().find(animation=>animation.transitionProperty==='transform');
  expect(highlight,'点击标签时高亮应连续滑动');
  const contents=dialog.querySelector('.take-editor-track');
  const slide=contents?.getAnimations().find(animation=>animation.transitionProperty==='transform');
  expect(slide,'点击标签时内容应和高亮一起滑动');
  for(const animation of [highlight,slide]){
    animation.pause();
    animation.currentTime=animation.effect.getTiming().duration/2;
  }
  stable();
  const progress=(left(indicator)-start)/(left(info)-left(audio));
  const contentProgress=(soundLeft-left(sound))/sound.getBoundingClientRect().width;
  expect(progress>0 && progress<1 && Math.abs(progress-contentProgress)<.03,
    '中途画面应显示同一步进的高亮和内容');

  for(const animation of [highlight,slide])animation.play();
  const frame=()=>new Promise(requestAnimationFrame);
  audio.click();
  await frame();
  info.click();
  await frame();
  audio.click();
  await frame();
  await Promise.allSettled([indicator,contents].flatMap(element=>
    element.getAnimations().map(animation=>animation.finished)));
  stable();
  expect(audio.getAttribute('aria-pressed')==='true' && !sound.inert && details.inert &&
    Math.abs(left(indicator)-start)<1 && Math.abs(left(sound)-soundLeft)<1,
    '快速切换后应停在最后一次点选的标签 '+JSON.stringify({
      selected:audio.getAttribute('aria-pressed'), soundInactive:sound.inert, infoInactive:details.inert,
      indicatorOffset:left(indicator)-start, soundOffset:left(sound)-soundLeft
    }));
}

async function checkRecordingCorrection() {
  const expect = (value, label) => { if (!value) throw Error(label); };
  const closeCorrection = async sheet => {
    const closed = new Promise(resolve=>sheet.addEventListener('close',resolve,{once:true}));
    sheet.querySelector('[aria-label="关闭"]').click();
    await closed;
  };
  const find = async selector => {
    const end = performance.now() + 4000;
    for (;;) {
      const element = document.querySelector(selector);
      if (element) return element;
      expect(performance.now() < end, '未找到 ' + selector);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  (await find('#libraryMenu')).click();
  const recordings = [...document.querySelectorAll('#libraryDrawer button')].find(button => button.textContent === '我的录音');
  expect(recordings, '存在我的录音入口');
  recordings.click();
  const setBottom = px => window.NativeMusic.receive('navigationBottom', px * devicePixelRatio);
  const bottom = selector => document.querySelector(selector).getBoundingClientRect().bottom;
  const at = (selector, y) => Math.abs(bottom(selector) - y) < 1;
  setBottom(24);
  const list = await find('#musicTools.recording-page');
  await Promise.all(list.getAnimations().map(animation => animation.finished));
  const checkList = () => {
    expect(at('#phoneApp', innerHeight) && at('#musicTools', innerHeight - 24), '录音列表仅内容区避让手势栏');
    expect(getComputedStyle(list.parentElement).backgroundColor === getComputedStyle(list).backgroundColor,
      '手势区与录音列表底色一致');
  };
  checkList();
  for (const id of ['missing-model','has-model']) {
    (await find('.take-row[data-take="' + id + '"]')).click();
    (await find('.take-voices button:nth-child(2)')).click();
    const sheet = await find('.take-correct-window[open]');
    const actions = [...sheet.querySelectorAll('.take-correction button:not([hidden])')];
    if (id === 'missing-model') {
      expect(at('.take-detail-backdrop', innerHeight), '没有封面时，默认背景也应铺到底边');
      expect(!actions.length && sheet.textContent.includes('从文件夹安装修音模型'), '缺少资源时只提示安装');
      await closeCorrection(sheet);
      (await find('#toolClose')).click();
      await find('.take-row');
      expect(!document.querySelector('.take-detail-backdrop'), '返回列表时移除录音封面');
      checkList();
    } else {
      await (await find('.take-detail-backdrop img')).decode();
      const art = document.querySelector('.take-detail-backdrop .take-art');
      expect(getComputedStyle(art).filter.includes('blur(') && bottom('.take-detail-backdrop .take-art') >= innerHeight,
        '磨砂封面延伸至系统手势区');
      // 打开动画会暂时平移窗口，等它结束后再检查安全区边界。
      const panels = [document.querySelector('#musicTools'), sheet];
      await Promise.all(panels.flatMap(panel => panel.getAnimations().map(animation => animation.finished)));
      for (const inset of [24,0,48,17.5]) {
        setBottom(inset);
        expect(at('.take-detail-backdrop', innerHeight) && at('.take-correct-shade', innerHeight), '背景和遮罩应铺到底边');
        expect(at('#musicTools', innerHeight - inset), '录音详情只避让一次系统导航栏');
        expect(bottom('.take-correct-window') <= innerHeight - inset - 11, '修音窗口底部应留出安全间距');
      }
      expect(actions.length === 1 && actions[0].textContent === 'Diff-Pitcher 模型修音', '只提供 Diff-Pitcher 修音');
      actions[0].click();
      const request = window.MusicHost.calls.find(item => item.action === 'recordCorrect');
      expect(request?.args.id === id && !('neural' in request.args), '修音请求只传录音 ID');
      (await find('.take-correct-cancel:not([hidden])')).click();
      expect(window.MusicHost.calls.find(item => item.action === 'recordCancel')?.args.id === id,'取消当前录音的修音任务');
      await find('.take-correction .take-run:not([hidden])');
      expect(sheet.querySelector('.take-correct-cancel').hidden,'取消后可再修音');
      await closeCorrection(sheet);
      const more = await find('.take-extra-actions');
      const infoTab = [...document.querySelectorAll('.take-editor-nav button')].find(button => button.textContent === '歌曲信息');
      infoTab.click();
      const score = await find('.take-note-score');
      const mix = await find('.take-extra-actions > details');
      const gridWidth = more.getBoundingClientRect().width;
      expect(gridWidth > 0 && [score,mix].every(el => Math.abs(el.getBoundingClientRect().width-gridWidth) < 1),
        '跟唱得分与混音设置各占一整行');
      mix.querySelector('summary').click();
      expect(mix.open && mix.querySelectorAll('input').length === 3, '混音设置可展开');
      const visibleAction = name => [...more.querySelectorAll('button:not([hidden])')].find(b=>b.textContent===name);
      expect(!visibleAction('导出修音清唱'),'未生成修音时隐藏修音清唱');
      const versions = await find('.take-export-version');
      const original = versions.querySelector('[value="voice"]');
      const tuned = versions.querySelector('[value="tuned"]');
      expect(original.checked && tuned.disabled,'未生成修音时只能保存原声');
      versions.querySelector('button').click();
      expect(sheet.open,'从保存选项直接打开修音弹窗');
      actions[0].click();
      expect(original.checked && tuned.disabled,'修音中不能选用未完成的音轨');
      window.NativeMusic.receive('reply',{id:window.MusicHost.correcting,ok:true,data:123});
      await find('.take-correction[data-state="ready"]');
      await closeCorrection(sheet);
      expect(tuned.checked && !tuned.disabled && versions.querySelector('button').hidden,'修音就绪后默认选中 AI 修音版');
      original.parentElement.click();
      expect(original.checked && !tuned.checked,'可以切回原声版');
      expect(!document.querySelector('.take-management select') && !visibleAction('重新修音'),'去掉音轨下拉框和重新修音入口');
      visibleAction('导出清唱').click();
      visibleAction('导出修音清唱').click();
      visibleAction('导出修改后的清唱').click();
      const edited = window.MusicHost.calls.find(item=>item.args.vocalEdit);
      expect(edited?.args.kind==='voice' && edited.args.vocalEdit.gain===1,'导出修改后的清唱附带编辑设置');
      const kinds = window.MusicHost.calls.filter(item=>item.action==='recordExport').map(item=>item.args.kind);
      expect(kinds.join(',')==='voice,tuned,voice','两种清唱分别导出原始和修音人声');
    }
  }
}

async function checkWorkLyricsAndMix() {
  const expect = (ok,label) => { if (!ok) throw Error(label); };
  const wait = async (predicate, label) => {
    const end = performance.now()+5000;
    while (!predicate()) {
      expect(performance.now()<end,'等待超时：'+label);
      await new Promise(resolve => setTimeout(resolve,20));
    }
    return predicate();
  };
  const button = (name,scope='#toolBody') => [...document.querySelectorAll(scope+' button')]
    .find(button => button.textContent.trim()===name);
  const info = () => button('歌曲信息','.take-editor-nav');
  const edit = () => button('修改歌词');
  const calls = window.MusicHost.calls;
  edit().click();
  const lyrics = document.querySelector('.take-lyrics-window[open]');
  const line = lyrics.querySelectorAll('textarea')[1];
  line.value = '手改第二句';
  line.dispatchEvent(new Event('input',{bubbles:true}));
  lyrics.querySelector('.take-run').click();
  button('编辑声音','.take-editor-nav').click();
  document.querySelector('.clip-controls').click();
  const clip = await wait(() => document.querySelector('.clip-slider input'),'剪辑界面');
  clip.value = '0.75';
  clip.dispatchEvent(new Event('input',{bubbles:true}));
  document.querySelector('#toolClose').click();
  await wait(() => !document.querySelector('.clip-slider')?.isConnected,'退出剪辑界面');
  info().click();
  edit().click();
  const recut = document.querySelector('.take-lyrics-window[open]');
  expect([...recut.querySelectorAll('textarea')].some(field => field.value==='手改第二句'),'改动剪辑后应保留手改歌词');
  recut.querySelector('.take-run').click();
  const version = document.querySelector('.take-export-version');
  const format = document.querySelector('.take-export-format');
  const save = button('保存作品');
  expect(version.querySelector(':checked').value==='voice','切换标签和剪辑后保留原声选择');
  const title = document.querySelector('.take-work-identity .tool-field input');
  const previousTitle = title.value;
  title.value = '';
  save.click();
  await wait(() => !save.disabled,'空歌名校验');
  expect(document.activeElement===title && document.querySelector('.take-management .take-meta').textContent==='请填写歌名',
    '歌名为空时提示补填并聚焦歌名');
  title.value = previousTitle;
  format.querySelector('[value="mp3"]').click();
  window.MusicHost.failNextPublish = true;
  save.click();
  expect(save.disabled && version.disabled && format.disabled,'保存时锁定人声和格式');
  await wait(() => !save.disabled,'保存失败后允许重试');
  const original = calls.find(call => call.action==='recordPublish');
  expect(original?.args.kind==='voice' && original.args.name.endsWith('.mp3'),'已有修音时仍可保存原声版 MP3');
  expect(!version.disabled && !format.disabled,'失败后可重新选择版本和格式');
  version.querySelector('[value="tuned"]').click();
  format.querySelector('[value="wav"]').click();
  save.click();
  const published = await wait(() => calls.filter(call => call.action==='recordPublish')[1],'保存作品');
  expect(published.args.kind==='tuned' && published.args.name.endsWith('.wav'),'保存 AI 修音版使用修音轨');
  expect(published.args.work.lyricCues[0].time===0 &&
    published.args.work.lyricCues[0].text==='手改第二句','成品歌词从剪辑起点重新计时');
  const workState = {song:{id:'published',title:'测试作品'},mode:1, position:.9,duration:2};
  window.NativeMusic.receive('state',{...workState,lyric:published.args.work.lyricCues});
  expect(document.querySelector('#musicLyricPanel .current')?.textContent.includes('第三句'),'成品按时间高亮歌词');
  window.NativeMusic.receive('state',{...workState,lyric:[],lyricPlain:'旧作品歌词'});
  expect(document.querySelector('#musicLyricPanel').textContent.includes('旧作品歌词'),'旧作品回退到纯歌词');

  const pending = await wait(() => [...document.querySelectorAll('.take-count')].find(span=>span.parentElement.textContent.startsWith('未修音'))?.parentElement,'待编辑录音');
  pending.click();
  (await wait(() => document.querySelector('[data-take="has-model"]'),'重新打开测试录音')).click();
  (await wait(info,'歌曲信息')).click();
  let mix = document.querySelector('.take-extra-actions > details');
  const [voice, music, delay] = mix.querySelectorAll('input');
  voice.value='87.5'; music.value='0'; delay.value='-318';
  button('生成混音','.take-extra-actions').click();
  await wait(() => button('播放混音','.take-extra-actions')?.hidden===false,'混音生成');
  document.querySelector('#toolClose').click();
  (await wait(() => document.querySelector('[data-take="has-model"]'),'返回录音列表')).click();
  (await wait(info,'重新进入歌曲信息')).click();
  mix = document.querySelector('.take-extra-actions > details');
  expect([...mix.querySelectorAll('input')].map(el=>el.value).join(',')==='87.5,0,-318','成功的混音参数应回填');
  document.querySelector('.take-export-version input[value="voice"]').click();
  button('保存作品').click();
  const mixed = await wait(() => calls.filter(call => call.action==='recordPublish')[2],'保存已有混音');
  expect(mixed.args.kind==='mix','原声版继续使用已生成的原声混音');
}

async function runLibraryChecks(checks) {
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, 'library-modes-'));
  const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml'};
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/result') {
      let message = '';
      req.setEncoding('utf8');
      for await (const chunk of req) message += chunk;
      res.end();
      finish(message);
      return;
    }
    const path = new URL(req.url, 'http://localhost').pathname;
    const type = types[extname(path)];
    if (!type || !/^\/app\/[\w.-]+$/.test(path)) return res.writeHead(404).end();
    try {
      let body = await readFile(new URL('../web' + path, import.meta.url));
      if (path === '/app/index.html') {
        body = body.toString().replace('<head>', `<head><script>(${installBridge})();</script>`)
          .replace('</body>', `<script>
            const report = body => fetch('/result', {method:'POST', body});
            const checks = [${checks.map(check => check.toString()).join(',\n')}];
            (async () => { for (const check of checks) await check(); })()
              .then(() => report('通过'), error => report(error.stack));
          </script></body>`);
      }
      res.setHeader('Content-Type', type + '; charset=utf-8');
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const browser = spawn(chrome, [
    '--headless', '--mute-audio', '--no-first-run', '--window-size=400,920', '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port + '/app/index.html'
  ], {stdio:'ignore', windowsHide:true});
  const exited = new Promise((resolve, reject) => { browser.once('exit', resolve); browser.once('error', reject); });
  let timer;
  try {
    assert.equal(await Promise.race([
      result, exited.then(code => { throw Error('无头 Chrome 提前退出 ' + code); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('未收到测试结果')), 24000); })
    ]), '通过');
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    browser.kill();
    await exited.catch(() => {});
    if (dirname(profile) === temp && await realpath(profile) === profile) {
      await rm(profile, {recursive:true, force:true, maxRetries:5});
    }
  }
}

const options = {skip:!chrome && '需要安装 Chrome 或设置 CHROME_PATH', timeout:30000};
test('安卓曲库、模式切换与 Diff-Pitcher 修音入口', options, () =>
  runLibraryChecks([checkLibrary, checkRecordingCorrection, checkWorkLyricsAndMix]));
test('曲库和伴奏准备进度刷新保留已加载的封面', options, () =>
  runLibraryChecks([checkLibraryCoverRefresh]));
test('录音编辑标签同步滑动并支持打断', options, () =>
  runLibraryChecks([checkRecordingTabTransition]));
