/* 黑绿网页界面与 APlayer 原生服务的适配层。外部文件名、标签、歌词只使用 textContent。 */
(() => {
  'use strict';
  const host = window.MusicHost;
  const pending = new Map();
  let serial = 0, tracks = [], listRows = [], queue = [], activeId = '', player = {}, filter = null;
  let separationState=null,separationRevision=null;
  const lyricJobs = new Map();
  let lyricVisible = false, lyricOffset = 0, sortKey = 'title', sortDirection = 1;
  const native = !!host;
  const fileAudio = new Audio();
  const guideAudio = new Audio();
  const guideGainKey = 'karaoke-guide-gain';
  let guideLevel = Math.max(0, Math.min(1, Number(localStorage.getItem(guideGainKey)) || 0));
  let guideUrl = '';
  let masterVolume = fileAudio.volume;
  let backingGain = 1;
  function applyTrackVolumes() {
    fileAudio.volume = fileAudio._karaokeTrack === 'accompaniment' ? masterVolume * backingGain : masterVolume;
    guideAudio.volume = guideLevel * masterVolume;
  }
  function bindBackingVolume() {
    const slider = $('#homePage [data-backing-volume]');
    slider.value = localStorage.getItem('sing-backing-volume') ?? '100';
    function update() {
      const percent = slider.value + '%';
      slider.nextElementSibling.textContent = percent;
      slider.setAttribute('aria-valuetext',percent);
      backingGain = slider.valueAsNumber / 100;
      if (native) void perform('karaokeBacking',{gain:backingGain});
      else applyTrackVolumes();
    }
    slider.addEventListener('input',update);
    slider.addEventListener('change',()=>localStorage.setItem('sing-backing-volume',slider.value));
    update();
  }
  let practice;
  let nativeFeedback;
  let stageRecording = false;
  function setGuideSource(url) {
    practice?.source(url || '');
    guideAudio.pause();
    guideUrl = url || '';
    guideAudio.removeAttribute('src');
    if (guideUrl) guideAudio.src = guideUrl;
    guideAudio.load();
    $('#quickVolume').value = Math.round(guideLevel * 100);
    $('#quickVolumeValue').textContent = $('#quickVolume').value + '%';
  }
  function alignGuide() {
    if (guideAudio.readyState && Math.abs(guideAudio.currentTime - fileAudio.currentTime) > 0.08)
      guideAudio.currentTime = fileAudio.currentTime;
  }
  function syncGuide() {
    if (!guideUrl || !guideLevel || fileAudio.paused || fileAudio.seeking || fileAudio.readyState < 3) {
      guideAudio.pause();
      return;
    }
    alignGuide();
    guideAudio.playbackRate = fileAudio.playbackRate;
    guideAudio.volume = guideLevel * masterVolume;
    if (guideAudio.paused) guideAudio.play().catch(error => {
      if (error.name !== 'AbortError') toast('原唱人声无法播放');
    });
  }
  for (const event of ['playing','pause','seeked','ratechange','volumechange','timeupdate'])
    fileAudio.addEventListener(event, syncGuide);
  for (const event of ['waiting','seeking','ended'])
    fileAudio.addEventListener(event, () => guideAudio.pause());
  guideAudio.addEventListener('loadedmetadata', alignGuide);

  const demoNavidromeEnabled = !native && !!document.getElementById('previewDarkMode');
  const demoNavidromeTracks = new Map();
  const demoNavidromeAlbums = demoNavidromeEnabled ? [
    {id:'city',name:'城市微光',artist:'北岸乐队',titles:['城市微光','末班车','街角的雨']},
    {id:'sea',name:'沿海公路',artist:'林小满',titles:['沿海公路','海风来信','灯塔以南']},
    {id:'night',name:'深夜电台',artist:'陈暮',titles:['深夜电台','给明天的留言','四点零七分']}
  ].map(({id,name,artist,titles})=>{
    const songs = titles.map((title,index)=>{
      const song = {id:'navidrome-demo:'+id+':'+index,title,artist,album:name,duration:12,
        navidromeDemo:true,sleeve:id,genre:{city:'独立摇滚',sea:'民谣',night:'流行'}[id],previewPitch:demoNavidromeTracks.size};
      demoNavidromeTracks.set(song.id,song);
      return song;
    });
    return {id,name,artist,songs,songCount:songs.length,sleeve:id};
  }) : [];
  let demoNavidromeConnected = false;
  let demoNavidromeAudioUrl = '';

  const browserFiles = new Map();
  const saved = readSaved();
  let browserPlaying = false, browserSpeed = 1, browserMode = 0, sleepTimer, browserEq, audioContext;
  let browserHistories = saved.history || [];
  let visibleIds = [], persistedMode = saved.karaoke !== false;
  const playlistSort=saved.playlistSort||{};
  let webSettings={darkTheme:'always_on',blackTheme:true,primaryColor:'#00e887',secondaryColor:'#00e887',coloredNaviBar:false,blacklist:[],hiddenIds:[],language:1,fontScale:1,ignoreFocus:false,sourceAction:0,playerBackdrop:1,bottom:3,animation:'classic',animationSpeed:1.5,ignoreMediaStore:false,coverSource:1,notifyBackground:true,...saved.webSettings};
  const playbackPrefs={...saved.playbackPrefs};
  const navPrefs={download:saved.navPrefs?.download!==false};

  const songScrubber=document.createElement('div');
  songScrubber.className='song-scrubber';
  songScrubber.innerHTML='<b class="song-clock" aria-hidden="true">00:00</b><div class="song-rail"><i aria-hidden="true"></i></div><small class="song-clock" aria-hidden="true">00:00</small>';
  const seekInput=$('#seek');
  seekInput.before(songScrubber);
  songScrubber.querySelector('.song-rail').append(seekInput);
  $('.song-progress-fill').remove();
  const elapsedClock=songScrubber.querySelector('b'), totalClock=songScrubber.querySelector('small');
  const sheet = document.createElement('dialog');
  sheet.id = 'musicTools';
  sheet.innerHTML = '<div class="row"><h2 id="toolTitle"></h2><button id="toolClose" class="close" aria-label="关闭"><svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/app/ui-icons.svg#close"></use></svg></button></div><div id="toolBody"></div>';
  appRoot.append(sheet);
  $('#toolClose').onclick = () => sheet.close();
  $('#libraryPage>.hint').hidden=true;
  const folderTab = document.createElement('button');
  folderTab.dataset.category = 'folder'; folderTab.role = 'tab'; folderTab.textContent = '文件夹';
  folderTab.setAttribute('aria-selected','false'); $('.library-tabs').append(folderTab);
  const musicPage = $('#musicPage');
  const musicInfo = $('.music-info');
  const musicCover = $('.music-cover');
  let viewSlide = null;
  const slideTime = 320;

  function layoutMusicView(lyrics) {
    if (lyrics) musicInfo.prepend(musicCover);
    else lyricPanel.before(musicCover);
    musicPage.classList.toggle('lyrics-view', lyrics);
    lyricPanel.hidden = !lyrics;
  }
  function setSlidePosition(position) {
    viewSlide.position = Math.min(1, Math.max(0,position));
    for (const animation of viewSlide.animations) animation.currentTime = viewSlide.position * slideTime;
  }
  function beginMusicSlide() {
    if (viewSlide) {
      cancelAnimationFrame(viewSlide.frame);
      return viewSlide.position;
    }
    const shared = [musicCover, $('#musicTitle'), musicCredits, addToPlaylist];
    layoutMusicView(false);
    const before = shared.map(el => el.getBoundingClientRect());
    layoutMusicView(true);
    centerMusicLyric('instant');
    const after = shared.map(el => el.getBoundingClientRect());
    const scale = musicPage.getBoundingClientRect().width / musicPage.offsetWidth || 1;
    const timing = {duration:slideTime, fill:'both'};
    const animations = [];
    shared.forEach((el,i) => {
      if (!after[i].height || !before[i].height) return;
      const dx = (before[i].left - after[i].left) / scale;
      const dy = (before[i].top - after[i].top) / scale;
      animations.push(el.animate([
        {translate:dx+'px '+dy+'px', scale:String(before[i].height/after[i].height)},
        {translate:'0px 0px', scale:'1'}
      ],timing));
    });
    animations.push(lyricPanel.animate([
      {translate:musicPage.offsetWidth+'px 0'}, {translate:'0px 0'}
    ],timing));
    for (const animation of animations) animation.pause();
    viewSlide = {animations,frame:0,position:0};
    setSlidePosition(lyricVisible ? 1 : 0);
    return viewSlide.position;
  }
  function finishMusicSlide(lyrics) {
    if (viewSlide) {
      cancelAnimationFrame(viewSlide.frame);
      for (const animation of viewSlide.animations) animation.cancel();
      viewSlide = null;
    }
    layoutMusicView(lyrics);
    if (lyrics) centerMusicLyric('instant');
  }
  function canSlide() {
    return !musicPage.hidden && musicPage.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function showMusicView(lyrics) {
    if (!lyrics) clearLyricPreview();
    if (lyrics === lyricVisible && !viewSlide) return;
    const start = canSlide() ? beginMusicSlide() : null;
    lyricVisible = lyrics;
    lyricsButton.setAttribute('aria-pressed',String(lyrics));
    coverButton.setAttribute('aria-pressed',String(!lyrics));
    const end = lyrics ? 1 : 0;
    if (start === null || start === end) return finishMusicSlide(lyrics);
    const duration = slideTime * Math.sqrt(Math.abs(end-start));
    const since = performance.now();
    function settle(now) {
      const t = Math.min(1, (now-since)/duration);
      setSlidePosition(end + (start-end) * (1-t)**3);
      if (t < 1) viewSlide.frame = requestAnimationFrame(settle);
      else finishMusicSlide(lyrics);
    }
    viewSlide.frame = requestAnimationFrame(settle);
  }
  const lyricsButton=button('歌词',()=>showMusicView(true));
  lyricsButton.id = 'showMusicLyrics'; lyricsButton.setAttribute('aria-pressed','false'); $('.music-header').insertBefore(lyricsButton, $('#musicMore'));
  const lyricPanel = document.createElement('div'); lyricPanel.id='musicLyricPanel'; lyricPanel.hidden=true; lyricPanel.setAttribute('aria-label','歌词'); $('.music-cover').after(lyricPanel);
  let selectedLyric = null;
  let confirmedLyric = null;
  const lyricAlignmentAnimations = new Set();
  const lyricPlayhead = button('', async () => {
    if (!selectedLyric || confirmedLyric === selectedLyric || lyricPageLocked()) return;
    const row = selectedLyric;
    const songId = player.song?.id;
    confirmedLyric = row;
    if (await perform('seek', {seconds:lyricSeconds(row)}) === null) {
      if (confirmedLyric === row) confirmedLyric = null;
      return;
    }
    if (confirmedLyric === row) {
      // 安卓桥接确认命令后，播放位置可能在下一次状态回传时才更新。
      setTimeout(() => {
        if (confirmedLyric === row) clearLyricPreview();
      }, 2000);
    }
    if (player.song?.id !== songId) return;
    if (!(native ? player.playing : !fileAudio.paused)) await perform('toggle');
  });
  lyricPlayhead.id = 'lyricPlayhead';
  lyricPlayhead.hidden = true;
  const headTime = document.createElement('span');
  lyricPlayhead.append(headTime);
  lyricPanel.after(lyricPlayhead);
  const singLyrics = $('.lyrics');
  for (const panel of [lyricPanel, singLyrics]) {
    const page = panel.parentElement;
    new MutationObserver(() => {
      if (page.hidden && selectedLyric?.parentElement === panel) clearLyricPreview();
    }).observe(page, {attributes:true, attributeFilter:['hidden']});
  }

  function lyricPageLocked() {
    return ['starting','recording'].includes(player.karaoke?.status);
  }
  function lyricSeconds(row) {
    return Math.max(0, Number(row.dataset.time) + lyricOffset);
  }
  function selectLyric(row) {
    if (!row || lyricPageLocked()) return;
    for (const animation of lyricAlignmentAnimations) animation.cancel();
    lyricAlignmentAnimations.clear();
    if (selectedLyric !== row) confirmedLyric = null;
    selectedLyric?.classList.remove('scrub-selected');
    selectedLyric = row;
    row.classList.add('scrub-selected');
    const panel = row.parentElement;
    if (panel.nextElementSibling !== lyricPlayhead) panel.after(lyricPlayhead);
    lyricPlayhead.hidden = false;
    headTime.textContent = time(lyricSeconds(row));
    lyricPlayhead.setAttribute('aria-label', '从 ' + headTime.textContent + ' 播放');
  }
  function lyricSelectionBaseline(root) {
    const panel = root.getBoundingClientRect();
    const head = lyricPlayhead.getBoundingClientRect();
    const scale = panel.height / root.offsetHeight || 1;
    // 预览缩放时，选中句仍位于播放头左上方。
    return (head.top + head.height / 2 - panel.top - root.parentElement.getBoundingClientRect().width * .052) / scale;
  }
  function alignLyric(row) {
    const panel = row.parentElement;
    panel.scrollTo({top:row.offsetTop + row.offsetHeight/2 - lyricSelectionBaseline(panel), behavior:'instant'});
  }
  function clearLyricPreview(animate = false) {
    const row = selectedLyric;
    const panel = selectedLyric?.parentElement;
    const start = animate && row && !matchMedia('(prefers-reduced-motion: reduce)').matches
      ? lyricRowCenter(row) : null;
    selectedLyric?.classList.remove('scrub-selected');
    selectedLyric = null;
    confirmedLyric = null;
    lyricPlayhead.hidden = true;
    if (!panel) return;
    centerPlayingLyric(panel);
    if (start === null) return;
    // 收起播放头会改变歌词区的留白，按选中句的屏幕位置补偿这次布局变化。
    const bounds = panel.getBoundingClientRect();
    const scale = bounds.height / panel.offsetHeight || 1;
    const shift = start - lyricRowCenter(row);
    if (Math.abs(shift) < 1) return;
    for (const line of panel.children) {
      const {top, bottom} = line.getBoundingClientRect();
      if (Math.max(bottom, bottom + shift) < bounds.top || Math.min(top, top + shift) > bounds.bottom) continue;
      const animation = line.animate(
        [{translate:`0 ${shift / scale}px`}, {translate:'0 0'}],
        {duration:300, easing:'cubic-bezier(.28,.06,.38,1)'}
      );
      lyricAlignmentAnimations.add(animation);
      animation.finished.then(
        () => lyricAlignmentAnimations.delete(animation),
        () => lyricAlignmentAnimations.delete(animation)
      );
    }
  }
  function lyricRowCenter(row) {
    const {top, height} = row.getBoundingClientRect();
    return top + height / 2;
  }
  const addToPlaylist = button('', () => {
    if (player.song?.id) selectPlaylist(player.song.id);
  });
  setUiIcon(addToPlaylist, 'add');
  addToPlaylist.setAttribute('aria-label', '添加到歌单');
  addToPlaylist.id = 'musicAddToPlaylist';
  addToPlaylist.setAttribute('aria-haspopup', 'dialog');
  $('.music-info').append(addToPlaylist);

  const musicCredits = document.createElement('div');
  musicCredits.className = 'music-credits';
  $('#musicArtist').before(musicCredits);
  musicCredits.append($('#musicArtist'), $('#musicAlbum'));
  $('.music-header > span').remove();
  $('.music-progress').before($('.music-info'));
  for (const back of [$('#musicBack'), $('#backToLibrary')]) {
    back.setAttribute('aria-label','返回曲库');
    back.replaceChildren(uiIcon('back'));
  }
  const musicViews=document.createElement('div');
  musicViews.className='music-views';
  const coverButton=button('封面',()=>showMusicView(false));
  coverButton.setAttribute('aria-pressed','true');
  musicViews.append(coverButton,lyricsButton);
  $('.music-header').append(musicViews);

  function readSaved(){try{return JSON.parse(localStorage.getItem('karaoke-player-v1')||'{}')}catch{return {}}}
  function save(){
    const localPlayback=demoNavidromeTracks.has(activeId)?readSaved():{
      current:activeId,position:fileAudio.currentTime,queue:queue.map(song=>song.id)
    };
    try{localStorage.setItem('karaoke-player-v1',JSON.stringify({playlists:listRows,history:browserHistories,karaoke:!listenOnly,speed:browserSpeed,mode:browserMode,current:localPlayback.current,position:localPlayback.position,queue:localPlayback.queue,playlistSort,webSettings,playbackPrefs,navPrefs,sourceRecords,tabOrder:Array.from(appRoot.querySelectorAll('[data-category]')).map(t=>t.dataset.category),tabs:Array.from(appRoot.querySelectorAll('[data-category]')).filter(t=>!t.hidden).map(t=>t.dataset.category)}))}
    catch{toast('浏览器未允许保存设置')}
  }
  function request(action,args={}){
    if(!native)return browserRequest(action,args);
    return new Promise((resolve,reject) => {
      const id = String(++serial);
      // 系统图片选择器由用户关闭，等待期间保留这次请求。
      const timer = (action === 'recordPickCover' || action === 'importCorrectionPack' || action === 'recordCorrect') ? null : setTimeout(() => {
        pending.delete(id);
        reject(new Error('操作超时，请检查手机服务'));
      }, ['recordMix','recordPublish'].includes(action) ? 300000 : 30000);
      pending.set(id,{resolve,reject,timer});
      host.request(JSON.stringify({id,action,args}));
    });
  }
  async function perform(action,args={}){try{const result=await request(action,args);if(['enqueue','speed','sleep','eqSave','desktopLyrics','lyricsImport','lyricsReload','lyricsOffset'].includes(action))toast('已更新');return result}catch(e){toast(e.message);return null}}
  window.NativeMusic = {
    receive(event,data){
      if (event === 'navigationBottom') {
        appRoot.style.setProperty('--navigation-bottom', (data / window.devicePixelRatio) + 'px');
        return;
      }
      if(event==='notice'){toast(String(data));return}
      if(event==='reply'){const p=pending.get(data.id);if(!p)return;clearTimeout(p.timer);pending.delete(data.id);data.ok?p.resolve(data.data):p.reject(new Error(data.error));}
      if(event==='library')applyLibrary(data);
      if(event==='state')applyState(data);
      if(event==='recordCorrectionProgress')updateCorrectionProgress(data.id,data);
    },
    back(){if(!$('#libraryDrawer').hidden){closeLibraryDrawer();return}const dialog=appRoot.querySelector('.take-correct-window[open],.take-work-menu[open]') || appRoot.querySelector('dialog[open]');if(dialog){if(dialog===sheet&&sheet.classList.contains('settings-page')&&sheet.dataset.title!=='设置')$('#toolClose').click();else dialog.close();return}if(!musicPage.hidden)return leaveMusicPlayer();if(!$('#libraryPage').hidden&&native){perform('background');return}navigate('library');}
  };
  function songInformation(id){
    try{return JSON.parse(localStorage.getItem('karaoke-song-info:'+id))||{}}catch{return {}}
  }
  function applyLibrary(data){
    tracks=(data.songs||[]).map(song=>Object.assign(song,songInformation(song.id)));
    listRows=data.playlists||[];
    browserHistories=data.history||browserHistories;
    for(const update of data.cloudSongs||[]){
      const song=cloudSongs.find(item=>item.id===update.id);
      if(song)song.accompaniment=update.accompaniment;
    }
    renderLibrary();
    syncMiniMode();
  }
  async function refreshLibrary(){
    // 主动加载消费请求本身的返回值，不依赖页面完成事件或延时。
    const data=await perform('library',{cloudIds:cloudSongs.map(song=>song.id)});
    if(Array.isArray(data?.songs))applyLibrary(data);
  }
  let playingWork;
  function findPlayerTrack(id) {
    return playingWork?.id === id ? playingWork : demoNavidromeTracks.get(id) || tracks.find(song=>song.id===id) || cloudSongs.find(song=>song.id===id);
  }
  function track(id){return findPlayerTrack(id) || player.song;}
  function time(n){n=Math.max(0,Math.floor(Number(n)||0));return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')}
  function cover(element,item){
    element.replaceChildren();
    if(item?.sleeve){
      const sleeve=takeElement('span','nav-sleeve');
      sleeve.dataset.sleeve=item.sleeve;
      element.append(sleeve);
    }else if(item?.cover){
      const img=document.createElement('img');
      img.alt='';
      if(element.classList.contains('nav-art')||element.classList.contains('collection-art'))img.loading='lazy';
      img.onerror=()=>{if(img.parentNode===element)setUiIcon(element,'note')};
      img.src=item.cover;
      element.append(img);
    }else setUiIcon(element,'note');
  }
  const modeIcons=['repeat','shuffle','repeat-one'];
  function syncPlaybackMode(){
    const index=Math.max(0,Math.min(2,Number(native?player.mode-1:browserMode)||0));
    const names=['列表循环','随机播放','单曲循环'];
    const button=$('#shuffleSongs'),label=names[index]+'('+(visibleIds.length+cloudSongs.length)+')';
    if($('#songCount').textContent!==label)$('#songCount').textContent=label;
    button.setAttribute('aria-label','播放模式：'+names[index]+'，点击切换为'+names[(index+1)%3]);button.title='点击切换播放模式：'+names[(index+1)%3];
    if(button.dataset.mode!==String(index)){
      setUiIcon(button.querySelector('.play-all-icon'), modeIcons[index]);
      button.dataset.mode=String(index);
    }
  }
  function previewNotification(){
    const body=openTool('通知栏预览');
    info(body,playbackPrefs['经典通知样式']?'经典通知样式':'系统媒体样式');
    const card=document.createElement('section');
    card.className='preview-notification';
    card.style.background=webSettings.notifyBackground?'#26332e':'#000';
    const title=document.createElement('strong');title.textContent=player.song?.title||'尚未选择歌曲';
    const artist=document.createElement('p');artist.textContent=player.song?.artist||'请先在曲库选择歌曲';
    card.append(title,artist);
    const controls=document.createElement('div');controls.className='preview-notification-controls';
    [['上一首','previous'],[(native?player.playing:!fileAudio.paused)?'暂停':'播放','toggle'],['下一首','next']].forEach(([label,command])=>{
      controls.append(button(label,async()=>{await perform(command);previewNotification()}));
    });
    card.append(controls);body.append(card);
    info(body,'开发页模拟通知，控制当前音频。手机系统通知需在安卓设备检查。');
  }
  if(!native)window.addEventListener('karaoke-dev-test',async event=>{
    if(event.detail==='notification')previewNotification();
    if(event.detail==='recording-correction'){
      try {
        await openCorrectionExample();
      } catch (error) {
        toast('打开《晴天》示例失败：' + error.message);
      }
    }
  });
  const qingtianVocalStart = 29.264;
  function qingtianExample(song, created) {
    if (song.title !== '晴天' || !song.artist?.includes('周杰伦') || !(song.duration > 0)) return null;
    const stems = [song.accompanimentByModel?.[selectedModel],song.accompaniment,
      ...Object.values(song.accompanimentByModel || {})].find(stem => stem?.vocalsUrl && stem.url);
    if (!stems) return null;
    return {
      id:'preview-correction-qingtian', title:song.title, artist:song.artist, album:song.album,
      sourceCover:song.cover, songId:song.id, sourceLyrics:song.lyric, sourceLyricOffset:song.lyricOffset, duration:song.duration,
      referenceUrl:stems.vocalsUrl, backingUrl:stems.url, useRealStems:true,
      offset:0, example:'available', index:0, created
    };
  }
  async function openCorrectionExample() {
    setPreviewState('library');
    closeLibraryDrawer();
    let sample = recordingExamples.find(row => row.useRealStems && !row.completedFile);
    if (!sample) {
      try {
        const response = await fetch('/dev-local/songs.json');
        if (response.ok) sample = (await response.json()).map(song => qingtianExample(song,Date.now())).find(Boolean);
      } catch {}
    }
    if (!sample) return toast('未找到《晴天》的完整分轨');
    await openRecording(sample);
  }
  function syncCurrentSong(){
    const library=appRoot.querySelector('#libraryPage');
    library.style.setProperty('--library-inset',getComputedStyle(library).paddingLeft);
    const currentId=String(player.song?.sourceSongId||activeId);
    appRoot.querySelectorAll('#libraryList .library-song').forEach(row=>{
      const current=row.dataset.songId===currentId;
      row.classList.toggle('is-current',current);
      const duration=Number(player.duration||player.song?.duration)||0;
      const progress=current&&duration?Math.min(100,Math.max(0,(Number(player.position)||0)/duration*100)):0;
      row.style.setProperty('--play-progress',progress+'%');
      const head=row.querySelector('.library-song-head');
      if(current)head.setAttribute('aria-current','true');
      else head.removeAttribute('aria-current');
    });
  }
  function isKaraokePlayback(){
    return !!player.song?.sourceSongId && !player.song?.recordingId;
  }
  function syncMiniMode(){
    const song=player.song;
    const karaoke=!listenOnly;
    $('#miniQueue').setAttribute('aria-label',karaoke?'演唱队列':'播放队列');
    const canControl=!karaoke||song?.recordingId||isKaraokePlayback();
    const candidate=findPlayerTrack(song?.sourceSongId||song?.id) || (isNavidromeSong(song)?song:null);
    const label=candidate?(hasPlayableAccompaniment(candidate)?'开始K歌':'演唱素材准备'):'选择演唱歌曲';
    setUiIcon($('#miniPlay'),karaoke&&!song?.recordingId?'mic':(player.playing?'pause':'play'));
    $('#miniPlay').setAttribute('aria-label',canControl?(player.playing?'暂停':'播放'):label);
  }
  function openMiniKaraoke(source){
    const song=findPlayerTrack(player.song?.id) || (isNavidromeSong(player.song)?player.song:null);
    if(song)return play(song.id,true,source);
    navigate('library');
    $('#toggleSearch').focus();
  }
  function applyState(data){
    if(native&&data.song?.id&&!data.song.recordingId){
      const sourceSongId=data.song.sourceSongId==null?null:String(data.song.sourceSongId);
      const {lyric,...fields}=songInformation(sourceSongId||data.song.id);
      const cover=data.song.cover||findPlayerTrack(sourceSongId)?.cover||'';
      data={...data,song:{...data.song,sourceSongId,cover,...fields},lyric:lyric??data.lyric};
    }
    if (selectedLyric && (player.song?.id !== data.song?.id || ['starting','recording'].includes(data.karaoke?.status))) clearLyricPreview();
    const previousCloudSong=player.song?.navidromeId;
    const cloudPlaybackStopped=previousCloudSong&&player.playing&&!data.playing;
    player=data;if(native)lyricOffset=-(data.lyricOffset||0);const song=data.song;
    if(native&&(song?.navidromeId||previousCloudSong)){
      void refreshCloudDownloadBadges(cloudPlaybackStopped||previousCloudSong!==song?.navidromeId);
    }
    practice?.setReferenceArtist(song?.artist);
    activeId=song?.id && song.id!=='-1' && song.id!=='0' ? song.id : '';
    syncCurrentSong();
    playing=!!data.playing; clearInterval(playTimer);
    if(data.separation)updateSeparation(data.separation);
    const duration=Math.max(0,Number(data.duration||song?.duration)||0),position=Math.max(0,Number(data.position)||0);
    const title=activeId&&song?.title || '尚未选择歌曲';
    $('#singTitle').textContent=title;$('#miniTitle').textContent=title;$('#musicTitle').textContent=title;
    $('#miniMeta').textContent=[song?.artist,song?.album].filter(Boolean).join(' · ');
    syncMiniMode();
    $('#musicArtist').textContent=song?.artist||'未知歌手';$('#musicAlbum').textContent=song?.album||'未知专辑';
    ['#seek','#musicSeek'].forEach(s=>{const el=$(s);el.max=duration||1;if(document.activeElement!==el)el.value=position;el.setAttribute('aria-valuetext',time(position)+' / '+time(duration));});
    if(elapsedClock.textContent!==time(position))elapsedClock.textContent=time(position);
    if(totalClock.textContent!==time(duration))totalClock.textContent=time(duration);
    $('#musicSeek').style.setProperty('--elapsed',(duration?Math.min(100,position/duration*100):0)+'%');
    $('#musicElapsed').textContent=time(position);$('.music-times span:last-child').textContent=time(duration);
    $('.song-seek-card').style.setProperty('--song-progress',(duration?position/duration*100:0)+'%');
    ['#musicPlay','#singPlay'].forEach(selector=>{
      const icon=playing?'pause':'play';
      setUiIcon($(selector),'sing-'+icon);
      $(selector).setAttribute('aria-label',playing?'暂停':'播放');
    });
    syncPlaybackMode();
    setUiIcon($('#musicRepeat'), modeIcons[native?data.mode-1:data.mode] || 'repeat');$('#musicRepeat').setAttribute('aria-label',['列表循环','随机播放','单曲循环'][native?data.mode-1:data.mode]||'列表循环');
    addToPlaylist.disabled = !song?.id || isNavidromeSong(song) || ['-1', '0'].includes(String(song.id));
    paintQueueState();
    $('#drawerSong').textContent=song?.title||'尚未选择歌曲';
    $('#drawerArtist').textContent=song?.title ? song.artist||'未知歌手' : '';
    $('#singStatus').textContent=(playing?'播放中':'已暂停')+' · '+time(position)+' / '+time(duration);
    renderKaraoke(data,position);
    const nextCover=song?.sleeve||song?.cover||'';if($('.music-cover').dataset.cover!==nextCover){$('.music-cover').dataset.cover=nextCover;cover($('.music-cover'),song);cover($('.mini-open .mini-cover'),song);cover($('.drawer-cover'),song)}
    if(filter&&song?.id&&visibleIds.includes(song.id))sourceRecords[filter.type+':'+filter.id]={id:song.id,position};
    if(filter&&Date.now()-(applyState.lastSave||0)>5000){applyState.lastSave=Date.now();save()}
    const next=queue[(queue.findIndex(t=>t.id===song?.id)+1)%Math.max(1,queue.length)];sourceNext.textContent=next?'下一首 · '+next.title:'下一首';
    const stageArt=song?.cover?'url('+JSON.stringify(song.cover)+')':'none';
    if(appRoot.style.getPropertyValue('--stage-art')!==stageArt)appRoot.style.setProperty('--stage-art',stageArt);
    if(visualSong&&visualSong!==song?.id&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      const effects={classic:[{opacity:0},{opacity:1}],parallax_push:[{transform:'translateX(8%)',opacity:.3},{transform:'translateX(0)',opacity:1}],card_squeeze:[{transform:'scale(.88)',opacity:.3},{transform:'scale(1)',opacity:1}],page_turn:[{transform:'perspective(800px) rotateY(-35deg)',opacity:.3},{transform:'perspective(800px) rotateY(0)',opacity:1}],slice_stagger:[{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 0 0 0)'}],dissolve_zoom:[{transform:'scale(1.1)',opacity:0},{transform:'scale(1)',opacity:1}]};$('.music-cover').animate(effects[webSettings.animation]||effects.classic,{duration:300/webSettings.animationSpeed,easing:'ease-out'});
    }visualSong=song?.id||'';
    renderLyrics(playbackPrefs['显示歌词翻译']===false?(data.lyric||[]).map(line=>({...line,translation:''})):data.lyric||[],position,data.lyricPlain);
    if (confirmedLyric?.classList.contains('current')) clearLyricPreview(true);
  }
  function centerMusicLyric(behavior){
    const current=lyricPanel.querySelector('.current');
    if(!current||!lyricPanel.clientHeight||selectedLyric?.parentElement===lyricPanel)return;
    const top=current.offsetTop+current.offsetHeight/2-lyricPanel.clientHeight*.19;
    lyricPanel.scrollTo({top,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':behavior});
  }
  function renderLyrics(lines,position,plain=''){
    const clock=position-lyricOffset;
    const index=lines.findLastIndex(line=>Number(line.time)<=clock);

    const key=JSON.stringify(lines.length ? lines : plain);
    if(lyricPanel.dataset.lines!==key){
      if (selectedLyric?.parentElement === lyricPanel) clearLyricPreview();
      lyricPanel.dataset.lines=key;
      lyricPanel.replaceChildren();
      if(!lines.length){
        if (plain) for (const text of plain.split(/\r?\n/)) lyricPanel.append(takeElement('p','',text));
        else lyricPanel.textContent='暂无歌词，可在更多中导入 LRC';
      }
      for(const line of lines){
        const row=button('',()=>{selectLyric(row); if (selectedLyric) alignLyric(row);});
        populateLyricRow(row,line,false);
        lyricPanel.append(row);
      }
    }
    const row=lyricPanel.children[index];
    const previous=lyricPanel.querySelector('.current');
    if(previous!==row){
      previous?.classList.remove('current');
      row?.classList.add('current');
      if(row&&lyricVisible)centerMusicLyric('smooth');
    }
  }
  function populateLyricRow(row,line,wordTiming=true) {
    row.dataset.time = line.time;
    const segments=wordTiming&&line.words?.length?line.words:[line];
    for(const segment of segments){
      const span=document.createElement('span');
      span.textContent=segment.text;
      span.dataset.time=segment.time;
      if(segment.end!=null)span.dataset.end=segment.end;
      row.append(span);
    }
    if(line.translation){
      const small=document.createElement('small');
      small.textContent=line.translation;
      row.append(small);
    }
  }
  function paintLyricProgress(row,clock,end) {
    const spans=row.querySelectorAll('span[data-time]');
    spans.forEach((span,i)=>{
      const start=Number(span.dataset.time);
      const until=Number(span.dataset.end??spans[i+1]?.dataset.time??end);
      const fraction=until>start?(clock-start)/(until-start):Number(clock>=start);
      span.style.setProperty('--lyric-fill',(100*Math.max(0,Math.min(1,fraction))).toFixed(2)+'%');
    });
  }
  function button(text,fn){const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=fn;return b}
  const lyricControl=$('.lyric-style-control');
  let lyricDisplay=localStorage.getItem('karaoke-lyric-display')==='line'?'line':'word';
  const lyricCharacters=typeof Intl.Segmenter==='function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;
  function estimateLyricWords(line,end){
    const start=Number(line.time);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||!line.text)return [];
    const characters=lyricCharacters
      ? Array.from(lyricCharacters.segment(line.text),item=>item.segment)
      : Array.from(line.text);
    return characters.map((text,i)=>({text,time:start+(end-start)*i/characters.length}));
  }
  const lyricButtons=lyricControl.querySelectorAll('[data-lyric-style]');
  const stageSettings=document.createElement('button');
  stageSettings.className='icon-button';stageSettings.setAttribute('aria-label','演唱设置');
  setUiIcon(stageSettings,'sing-settings');
  const scoreHeading=document.createElement('h1');
  scoreHeading.className='sing-score-heading';
  scoreHeading.textContent='跟唱评分';
  scoreHeading.hidden=localStorage.getItem('karaoke-show-score')==='off';
  const scoreValue=document.createElement('span');
  scoreHeading.append(scoreValue);
  lyricControl.replaceWith(scoreHeading,stageSettings);
  function showStageScore(score) {
    const text=score == null ? '' : score+' 分';
    if(scoreValue.textContent!==text)scoreValue.textContent=text;
  }
  function setRecordingControl(state, seconds = 0) {
    stageRecording=state==='starting'||state==='recording';
    const record=$('#recordButton');
    const label=state==='starting'?'取消录音':state==='recording'?time(seconds):'录音';
    if(record.textContent!==label)record.textContent=label;
    const accessibleLabel=state==='recording'?'正在录音，点击结束并保存':state==='starting'?label:'开始录音';
    const pressed=String(state==='recording');
    if(record.getAttribute('aria-label')!==accessibleLabel)record.setAttribute('aria-label',accessibleLabel);
    if(record.getAttribute('aria-pressed')!==pressed)record.setAttribute('aria-pressed',pressed);
  }
  stageSettings.onclick=openStageSettings;
  function openStageSettings(){
    const body=openTool('演唱设置');
    const currentSong=player.song;
    const songId=currentSong?.sourceSongId ?? currentSong?.id;
    if(songId!=null && songId!=='' && !currentSong.recordingId){
      const entry=action(body,'本曲录音',()=>{
        if(['starting','recording'].includes(player.karaoke?.status))return;
        void recordingsSheet({songId, songTitle:currentSong.title});
      });
      entry.classList.add('stage-song-recordings');
      entry.prepend(uiIcon('recordings'));
      if(['starting','recording'].includes(player.karaoke?.status)){
        entry.disabled=true;
        entry.append('（录音结束后可查看）');
      }
    }
    const scoreSwitch=input(body,'显示跟唱评分','','checkbox');
    scoreSwitch.setAttribute('role','switch');
    scoreSwitch.checked=!scoreHeading.hidden;
    scoreSwitch.onchange=()=>{
      scoreHeading.hidden=!scoreSwitch.checked;
      localStorage.setItem('karaoke-show-score',scoreSwitch.checked?'on':'off');
    };
    body.append(lyricControl);
    const displayControl=document.createElement('div');
    displayControl.className='lyric-style-control';
    displayControl.setAttribute('role','group');
    displayControl.setAttribute('aria-label','歌词显示');
    const displayLabel=document.createElement('span');
    displayLabel.textContent='歌词显示';
    const displayOptions=document.createElement('div');
    for(const [value,label] of [['word','逐字高亮'],['line','逐行高亮']]){
      const choice=button(label,()=>{
        if(lyricDisplay===value)return;
        lyricDisplay=value;
        for(const option of displayOptions.children)option.setAttribute('aria-pressed',String(option===choice));
        localStorage.setItem('karaoke-lyric-display',lyricDisplay);
        renderKaraoke(player,Number(player.position)||0);
      });
      choice.setAttribute('aria-pressed',String(lyricDisplay===value));
      displayOptions.append(choice);
    }
    displayControl.append(displayLabel,displayOptions);
    body.append(displayControl);
    {
      const pitchStyle=document.createElement('label');
      const pitchStyleSelect=document.createElement('select');
      pitchStyleSelect.setAttribute('aria-label','音准显示样式');
      for(const [value,label] of [['bars','KTV 横条'],['curve','音高曲线'],['dots','音高散点']]){
        pitchStyleSelect.add(new Option(label,value));
      }
      pitchStyleSelect.value=localStorage.getItem('karaoke-pitch-style')||'bars';
      if(!pitchStyleSelect.value)pitchStyleSelect.value='bars';
      pitchStyleSelect.onchange=()=>{
        localStorage.setItem('karaoke-pitch-style',pitchStyleSelect.value);
        (nativeFeedback||practice)?.setPitchStyle(pitchStyleSelect.value);
      };
      pitchStyle.append('音准样式',pitchStyleSelect);body.append(pitchStyle);
    }
  }
  let lyricWork=Promise.resolve();
  function analyzeLyrics(stem,lines,language,signal){
    const result=lyricWork.then(async()=>{
      signal?.throwIfAborted();
      const response=await fetch('/dev-local/lyrics',{signal,method:'POST',headers:{'Content-Type':'application/json','X-Karaoke-Lyrics':'1'},
        body:JSON.stringify({stem,lines,language})});
      if(!response.ok)throw Error(response.status===409?'已有歌词分析任务，请稍后重试。':'本机歌词分析失败，请检查开发服务。');
      const aligned=await response.json();
      if(!aligned.some(line=>line.words?.length))throw Error('未找到可用的逐字时间，请核对人声和歌词语言。');
      return aligned;
    });
    lyricWork=result.catch(()=>{});
    return result;
  }
  function applyAlignedLyrics(song,lines){
    localStorage.setItem('karaoke-lyrics:'+song.id,JSON.stringify(lines));
    song.lyric=lines;
    if(activeId===song.id){fileAudio._lyric=lines;browserState()}
  }
  async function prepareKaraokeLyrics(song,{regenerate=false}={}){
    const stem=song.accompaniment?.vocalsUrl;
    const lines=song.lyric;
    if(songInformation(song.id).lyric)return;
    if(!hasPlayableAccompaniment(song)||!stem?.startsWith('/dev-local/')||(!regenerate&&lines?.some(line=>line.words?.length)))return;
    if([...lyricJobs.keys()].some(track=>track.id===song.id))return;
    const text=(lines||[]).map(line=>line.text).join('');
    const language=!text?null:/[\u3040-\u30ff]/.test(text)?'ja':/[\uac00-\ud7af]/.test(text)?'ko':/\p{Script=Han}/u.test(text)?'zh':'en';
    const controller=new AbortController();
    lyricJobs.set(song,controller);
    renderPreparationQueue();
    try{
      const aligned=await analyzeLyrics(stem,lines||[],language,controller.signal);
      controller.signal.throwIfAborted();
      if(song.lyric===lines&&song.accompaniment?.vocalsUrl===stem)applyAlignedLyrics(song,aligned);
    }catch(error){if(!controller.signal.aborted)toast('《'+song.title+'》'+error.message)}
    finally{if(lyricJobs.get(song)===controller)lyricJobs.delete(song);renderPreparationQueue()}
  }
  function bindLyricGestures(page, panel) {
    const music = page === musicPage;
    const canScrub = () => (!music || lyricVisible) && panel.childElementCount && !lyricPageLocked();
    let gesture = null;
    let suppressClick = false;
    function previewLyric(y) {
      if (!selectedLyric) {
        const current = panel.querySelector('.current') || panel.firstElementChild;
        selectLyric(current);
        if (music) {
          alignLyric(current);
          gesture.scrollTop = panel.scrollTop;
        }
      }
      const scale = panel.getBoundingClientRect().height / panel.offsetHeight || 1;
      const top = gesture.scrollTop + (gesture.y-y)/scale;
      panel.scrollTo({top, behavior:'instant'});
      // K 歌保留原有留白。手势可越过滚动边界选到首尾句。
      const focus = (music ? panel.scrollTop : top) + lyricSelectionBaseline(panel);
      const rows = panel.children;
      let low = 0, high = rows.length-1;
      // 以相邻两行中心的中点划分选区，换行和翻译都会改变行高。
      while (low < high) {
        const mid = (low+high) >>> 1;
        const a = rows[mid], b = rows[mid+1];
        const boundary = (a.offsetTop+a.offsetHeight/2 + b.offsetTop+b.offsetHeight/2)/2;
        if (focus < boundary) high = mid;
        else low = mid+1;
      }
      const selected = rows[low];
      if (selected !== selectedLyric) selectLyric(selected);
    }
    function cancelSwipe() {
      if (gesture?.scrubbing) clearLyricPreview();
      if (gesture?.start !== undefined) showMusicView(lyricVisible);
      gesture = null;
    }
    if (music) musicCover.addEventListener('dragstart', event => event.preventDefault());
    page.addEventListener('pointerdown', event => {
      if (!event.isPrimary) { cancelSwipe(); return; }
      suppressClick = false;
      gesture = null;
      const onLyrics = panel.contains(event.target);
      if ((!music && !onLyrics) || event.button !== 0 || (!onLyrics && event.target.closest('button,input,a,select,textarea,.music-progress'))) return;
      gesture = {id:event.pointerId, x:event.clientX, y:event.clientY, scrollTop:panel.scrollTop, songId:player.song?.id,
        onLyrics, axis:null, width:page.getBoundingClientRect().width};
    });
    page.addEventListener('pointermove', event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const dx = Math.abs(event.clientX - gesture.x), dy = Math.abs(event.clientY - gesture.y);
      if (!gesture.axis && Math.max(dx,dy) >= 10) {
        if (dx > dy * 1.25) gesture.axis = 'x';
        else if (dy > dx * 1.25) gesture.axis = 'y';
        if (music && gesture.axis === 'x') page.setPointerCapture(event.pointerId);
      }
      if (music && gesture.axis === 'x' && canSlide()) {
        const delta = (gesture.x - event.clientX) / gesture.width;
        if (gesture.start === undefined && (viewSlide || (lyricVisible ? delta < 0 : delta > 0))) {
          gesture.start = beginMusicSlide();
        }
        if (gesture.start !== undefined) setSlidePosition(gesture.start + delta);
      }
      if (gesture.axis === 'y' && gesture.onLyrics && canScrub() && gesture.songId === player.song?.id) {
        if (!page.hasPointerCapture(event.pointerId)) page.setPointerCapture(event.pointerId);
        suppressClick = true;
        gesture.scrubbing = true;
        previewLyric(event.clientY);
      }
    });
    page.addEventListener('pointerup', event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x;
      if (gesture.scrubbing && selectedLyric) {
        if (canScrub() && gesture.songId === player.song?.id) {
          previewLyric(event.clientY);
          if (music) alignLyric(selectedLyric);
        } else clearLyricPreview();
        gesture = null;
        return;
      }
      const horizontal = music && gesture.axis === 'x';
      const flip = horizontal && Math.abs(dx) >= Math.max(28,gesture.width * .12);
      gesture = null;
      if (horizontal) {
        suppressClick = true;
        showMusicView(flip ? dx < 0 : lyricVisible);
      }
    });
    page.addEventListener('pointercancel', cancelSwipe);
    page.addEventListener('lostpointercapture', event => {
      if (gesture?.id === event.pointerId && event.target === page) cancelSwipe();
    });
    page.addEventListener('click', event => {
      if (suppressClick && event.detail) {
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },true);
    let wheelDistance = 0, wheelIdle = 0;
    panel.addEventListener('wheel', event => {
      if (event.ctrlKey || !canScrub()) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? panel.clientHeight : 1);
      if (Math.sign(delta) !== Math.sign(wheelDistance)) wheelDistance = 0;
      wheelDistance += delta;
      clearTimeout(wheelIdle);
      wheelIdle = setTimeout(() => { wheelDistance = 0; }, 160);
      if (Math.abs(wheelDistance) < 48) return;
      const rows = Array.from(panel.children);
      const index = rows.indexOf(selectedLyric || panel.querySelector('.current'));
      const row = rows[Math.max(0, Math.min(rows.length - 1, index + Math.sign(wheelDistance)))];
      wheelDistance = 0;
      selectLyric(row);
      alignLyric(row);
    }, {passive:false});
  }
  bindLyricGestures(musicPage, lyricPanel);
  bindLyricGestures($('#homePage'), singLyrics);

  let lyricStyle=localStorage.getItem('karaoke-lyric-style')==='apple'?'apple':'standard';
  function centerPlayingLyric(panel) {
    if (panel === lyricPanel) centerMusicLyric('instant');
    else centerKaraokeLyric(panel.querySelector('.current'), false);
  }
  function centerKaraokeLyric(row, animate) {
    if (!row || selectedLyric?.parentElement === singLyrics) return;
    const apple = singLyrics.dataset.style === 'apple';
    const top = apple ? row.offsetTop - singLyrics.clientHeight * .18
      : row.offsetTop - singLyrics.clientHeight * .43 + row.offsetHeight / 2;
    singLyrics.scrollTo({top, behavior:animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant'});
  }
  function applyLyricStyle(){
    const root=$('.lyrics');
    root.dataset.style=lyricStyle;
    for(const button of lyricButtons)button.setAttribute('aria-pressed',String(button.dataset.lyricStyle===lyricStyle));
    delete root.dataset.current;
    if(player.song)renderKaraoke(player,Number(player.position)||0);
    localStorage.setItem('karaoke-lyric-style',lyricStyle);
  }
  for(const button of lyricButtons)button.onclick=()=>{
    lyricStyle=button.dataset.lyricStyle;
    applyLyricStyle();
  };
  applyLyricStyle();
  function renderKaraoke(data,position){
    const session=data.karaoke||{},recording=['starting','recording'].includes(session.status),record=$('#recordButton');
    if (native) {
      setRecordingControl(session.status,session.seconds);
      record.disabled=!recording&&(!activeId||/^(正在|下载|RMVPE 音高分析)/.test(session.referenceStatus||''));
    }
    if(session.status==='failed'&&renderKaraoke.error!==session.error){renderKaraoke.error=session.error;toast(session.error||'录音失败')}
    if(session.status==='complete'&&renderKaraoke.completed!==session.id){renderKaraoke.completed=session.id;toast(session.noteScore?'跟唱得分 '+session.noteScore.score+' / 10000 · 已保存录音':'已保存录音，本次没有可评分的参考音符')}
    if(session.status==='discarded'&&renderKaraoke.discarded!==session.id){renderKaraoke.discarded=session.id;toast('录音不足 3 秒，未保存')}
    const kind=data.song?.karaokeTrack||fileAudio._karaokeTrack||'accompaniment';
    appRoot.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.mode==='原唱'?'original':'accompaniment')===kind)));
    $('.now-song-info p').textContent=activeId?[kind==='original'?'原唱':'',recording?'录音中 '+time(session.seconds):''].filter(Boolean).join(' · '):'';
    const root=$('.lyrics'),lines=data.lyric||[],duration=Number(data.duration)||0;
    const key=JSON.stringify([lyricDisplay,lyricDisplay==='word'?duration:0,lines]);
    if(root.dataset.lines!==key || root.dataset.layout!==root.dataset.style){
      if (selectedLyric?.parentElement === root) clearLyricPreview();
      root.dataset.lines=key;
      root.dataset.layout=root.dataset.style;
      delete root.dataset.current;
      root.replaceChildren();
      if(!lines.length)root.textContent='暂无歌词';
      for(const [index,line] of lines.entries()){
        const row=document.createElement('p');
        row.dataset.time=line.time;
        const words=lyricDisplay==='word' ? (line.words?.length ? line.words
          : estimateLyricWords(line,Number(lines[index+1]?.time??duration))) : [];
        if(words.length){
          for(const word of words){
            const span=document.createElement('span');
            span.textContent=word.text;
            span.dataset.time=word.time;
            row.append(span);
          }
        }else row.textContent=line.text;
        root.append(row);
      }
    }
    const rows=root.children;
    let index=lines.length-1;
    while(index>=0 && Number(lines[index].time)+lyricOffset>position)index--;
    if(root.dataset.current!==String(index)){
      const adjacent=root.dataset.current!==undefined && Math.abs(Number(root.dataset.current)-index)===1;
      root.dataset.current=index;
      for(let i=0;i<rows.length;i++){
        rows[i].classList.toggle('current',i===index);
        rows[i].classList.toggle('upcoming',i===index+1);
        if(root.dataset.style==='apple'){
          rows[i].classList.toggle('pending',i>index);
        }
      }
      centerKaraokeLyric(rows[index], root.dataset.style === 'apple' ? adjacent : data.playing);
    }
    for(const span of rows[index]?.querySelectorAll('span[data-time]')||[]){
      span.classList.toggle('lyric-word-sung',Number(span.dataset.time)+lyricOffset<=position);
    }
    const scoredSong=String(data.song?.sourceSongId??data.song?.id)===String(session.songId);
    const score=scoredSong?session.noteScore:null;
    if(native)showStageScore(score?.score);
    if(nativeFeedback){nativeFeedback.update(data,position);return}
    $('.pitch-panel').hidden=!recording&&!score&&!session.referenceStatus&&!session.reference?.length&&!session.pitches?.length;
    const points=(session.pitches||[]).filter(p=>p[0]>=position-8&&p[0]<=position+8&&p[1]>0),reference=session.reference||[];
    const y=hz=>Math.max(3,Math.min(73,76-(69+12*Math.log2(hz/440)-40)*1.6));const path=items=>items.map((p,i)=>(i?'L':'M')+((p[0]-position+8)*20).toFixed(1)+' '+y(p[1]).toFixed(1)).join(' ');
    const notes=[];
    for(const [at,hz] of reference){
      const note=Math.round(69+12*Math.log2(hz/440));
      const previous=notes.at(-1);
      if(previous?.note===note&&at-previous.end<.006)previous.end=at+.01;
      else notes.push({start:at,end:at+.01,note});
    }
    const notePath=notes.map(({start,end,note})=>{
      const height=y(440*2**((note-69)/12));
      return 'M'+((start-position+8)*20).toFixed(1)+' '+height.toFixed(1)+'H'+((end-position+8)*20).toFixed(1);
    }).join(' ');
    $('.pitch-notes path').setAttribute('d',notePath);$('#pitchTrace').setAttribute('d',path(points));$('#pitchDot').style.display='none';
    $('.pitch-caption small').textContent=score?'已唱音准 '+Math.round(100*score.hits/(score.visited??score.total))+'%':session.referenceStatus||(recording?(session.pitchHz?Math.round(session.pitchHz)+' Hz':'录音中'):reference.length?'RMVPE 参考音高':'待录音');
  }
  const recordingExamples = [];
  function addRecordingExamples(songs) {
    if (!songs.length) return;
    const samples = [...songs.filter(song => song.cover), ...songs.filter(song => !song.cover)];
    const now = Date.now();
    const fullExample = songs.map(song => qingtianExample(song,now)).find(Boolean);
    if (fullExample) recordingExamples.push(fullExample);
    const takes = [
      [0,192,'ready'], [1,238,'available'], [2,3,'unavailable'], [3,164,'ready'],
      [0,188,'available'], [4,214,'failed'], [5,1,'unavailable'], [6,273,'available'],
      [7,126,'ready'], [8,54,'available'], [2,77,'unavailable'], [1,311,'available']
    ];
    takes.forEach(([slot,duration,state],index) => {
      const song = samples[slot % samples.length];
      if (song.id === fullExample?.songId) return;
      recordingExamples.push({
        id:'preview-take-' + song.id + '-' + index, songId:song.id, title:song.title,
        duration:Math.min(duration, Math.floor(song.duration) || duration), example:state, index,
        created:now - (index * 5 * 3600 + 90) * 1000
      });
    });
    if (fullExample) {
      const original = songs.find(song => song.id === fullExample.songId);
      if (original.url) recordingExamples.push({
        ...fullExample, id:'completed-'+fullExample.id, completedFile:fullExample.title+'.mp3',
        completedUrl:original.url, example:'ready'
      });
    }
    const finished = recordingExamples.filter(row => row.example === 'ready' && !row.completedFile);
    recordingExamples.push(...finished.map((row,i) => ({
      ...row, id:'completed-'+row.id, created:now-i*3600000,
      duration:Math.min(8,row.duration), completedFile:row.title+'.wav'
    })));
  }
  const recordingLabels = {
    completed:'已保存', ready:'已修音', available:'未修音', unavailable:'缺少参考', failed:'修音失败',
    running:'修音中', original:'仅原声', mixed:'已有混音'
  };
  const correctionJobs = new Map();
  let onRecordingChange, onCorrectionProgress, releaseRecordingAudio;
  function clearRecordingAudio() {
    appRoot.querySelector('.take-work-menu[open]')?.close();
    sheet.parentElement.querySelector(':scope > .take-detail-backdrop')?.remove();
    appRoot.querySelector('.take-lyrics-window[open]')?.close();
    onRecordingChange = null;
    onCorrectionProgress = null;
    releaseRecordingAudio?.();
    releaseRecordingAudio = null;
  }
  function takeElement(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function canCorrect(row) {
    if (native) return row.referenceAvailable && !row.completedFile;
    return row.example ? row.example !== 'unavailable' : /^\/dev-(?:local|fixtures)\//.test(row.referenceUrl || '');
  }
  function takeState(row) {
    if (row.completedFile) return 'completed';
    if (correctionJobs.has(row.id)) return 'running';
    if (row.correctionError) return 'failed';
    if (native) return row.correctionVersion ? 'ready' : canCorrect(row) ? 'available' : 'unavailable';
    if (row.example) return row.example;
    if (row.hasCorrection) return 'ready';
    return canCorrect(row) ? 'available' : 'unavailable';
  }
  function takeBadge(row) {
    const state = takeState(row);
    const el = takeElement('span', 'take-badge', recordingLabels[state]);
    el.dataset.state = state;
    return el;
  }
  function updateCorrectionProgress(id,{processed,total}) {
    const job = correctionJobs.get(id);
    if (!job || !Number.isFinite(total) || total <= 0 || !Number.isFinite(processed)) return;
    const previous = job.progress;
    const done = Math.max(previous?.processed ?? 0,Math.min(processed,total));
    if (previous?.processed === done && previous.total === total) return;
    job.progress = {processed:done,total,percent:Math.min(99,Math.floor(done/total*100))};
    onCorrectionProgress?.(id);
    if (sheet.open && sheet.dataset.title === '排队列表' && previous?.percent !== job.progress.percent)
      renderPreparationQueue();
  }
  function sourceSong(row) {
    if (row.songId != null) return tracks.find(s=>String(s.id)===String(row.songId)) || {};
    if (row.example) return {};
    if (row.referenceUrl) {
      const song = tracks.find(s=>s.accompaniment?.vocalsUrl===row.referenceUrl);
      if (song) return song;
    }
    const matches = tracks.filter(s=>s.title===row.title);
    return matches.length===1 ? matches[0] : {};
  }
  function originalArt(row) {
    return row.sourceCover || sourceSong(row).cover || (native && row.songId ? '/cover/' + encodeURIComponent(row.songId) : '');
  }
  function sleeveIndex(row) {
    if (/^preset:[0-3]$/.test(row.customCover)) return Number(row.customCover.slice(-1));
    let pattern = row.index;
    if (pattern === undefined) {
      pattern = 0;
      for (const c of row.title || '') pattern = (pattern * 31 + c.codePointAt(0)) >>> 0;
    }
    return pattern % 4;
  }
  async function loadTakePhoto(row, sleeve) {
    const img = new Image();
    img.alt = '';
    try {
      if (native) {
        img.loading = 'lazy';
        img.src = '/recording-cover/' + encodeURIComponent(row.id) + '/' + encodeURIComponent(row.customCover.slice(6));
      } else {
        const blob = row.example ? row.coverBlob : await (await import('./recorded-songs.js')).loadCover(row.id);
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        img.onload = () => URL.revokeObjectURL(url);
        img.onerror = () => { URL.revokeObjectURL(url); img.remove(); };
        img.src = url;
      }
      if (native) img.onerror = () => img.remove();
      sleeve.append(img);
    } catch { img.remove(); }
  }
  function takeArtwork(row, withRecord = false) {
    const art = takeElement('span', 'take-art');
    art.setAttribute('aria-hidden','true');
    art.dataset.cover = String(sleeveIndex(row));
    if (withRecord) art.append(takeElement('i','take-vinyl'));
    const sleeve = takeElement('i','take-sleeve');
    art.append(sleeve);
    if (row.customCover?.startsWith('photo:')) loadTakePhoto(row,sleeve);
    else if (!row.customCover && row.example && !row.useRealStems) {
      sleeve.classList.add('mini-cover');
      cover(sleeve,sourceSong(row));
    }
    else if (!row.customCover && row.id) {
      const url = originalArt(row);
      if (url) {
        const img = new Image(); img.alt=''; img.onerror=()=>img.remove(); img.src=url;
        sleeve.append(img);
      }
    }
    return art;
  }
  const takeActions = {
    completed:'分享或导出',
    ready:'去修音', available:'去修音', unavailable:'去修音', failed:'去修音',
    running:'去修音', original:'去修音', mixed:'去修音'
  };
  function recordingPage(title, back, backLabel) {
    const body = settingsPage(title, back, backLabel);
    sheet.classList.add('recording-page');
    sheet.scrollTop = 0;
    $('#toolClose').focus({preventScroll:true});
    return body;
  }
  function recordingDate(timestamp) {
    const date = new Date(timestamp);
    const today = new Date();
    if (today.toDateString() === date.toDateString()) return '今天';
    today.setDate(today.getDate() - 1);
    if (today.toDateString() === date.toDateString()) return '昨天';
    return date.toLocaleDateString('zh-CN', {year:'numeric', month:'long', day:'numeric'});
  }
  function takeTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit', hour12:false});
  }
  function previewRecordingRows() {
    return native ? [] : recordingExamples.filter(row => isInLibrary(sourceSong(row))).map(row => {
      if (!row.completedFile) return row;
      try {
        const work = JSON.parse(localStorage.getItem('karaoke-work:'+row.id));
        return work ? {...row,work} : row;
      } catch { return row; }
    });
  }
  function storedRecordings() {
    return native ? request('recordings') : import('./recorded-songs.js').then(store => store.listTakes());
  }
  async function deleteRecording(row) {
    if (correctionJobs.has(row.id)) throw Error('请等修音结束后再删除');
    if (row.example) {
      const index = recordingExamples.findIndex(example => example.id === row.id);
      if (index >= 0) recordingExamples.splice(index, 1);
      return;
    }
    if (native) await request('recordDelete',{id:row.id});
    else await (await import('./recorded-songs.js')).deleteTake(row.id);
  }
  function recordingAudio(row, kind) {
    const path = '/recording-audio/' + encodeURIComponent(row.id) + '/' + kind;
    return kind === 'tuned' ? path + '?v=' + encodeURIComponent(row.correctionVersion) : path;
  }
  function saveRecordingWork(row, work) {
    return native ? request('recordWork',{id:row.id,work}) :
      import('./recorded-songs.js').then(store => store.saveWork(row.id,work));
  }
  async function recordingsSheet(view = {}) {
    const forSong = view.songId != null;
    const body = recordingPage(forSong ? '本曲录音' : view.playlist ? '已完成作品' : '我的录音',
      forSong ? openStageSettings : () => sheet.close(),
      forSong ? '返回演唱设置' : '返回曲库');
    if (forSong) {
      const title = takeElement('h3','take-current-song',view.songTitle || '当前歌曲');
      title.dataset.userText = '';
      body.append(title);
    }
    const filters = takeElement('div','take-filters');
    filters.setAttribute('role','group');
    filters.setAttribute('aria-label','筛选录音');
    const list = takeElement('div','recorded-songs','正在读取录音…');
    const layouts = takeElement('div','take-layouts');
    layouts.setAttribute('role','group');
    layouts.setAttribute('aria-label','录音分组方式');
    let bySong = !forSong && webSettings.recordingLayout === 'song';
    const layoutButtons = ['按日期','按歌曲'].map((label,i) => {
      const control = button(label, () => {
        bySong = i === 1;
        webSettings.recordingLayout = bySong ? 'song' : 'date';
        save();
        renderRows();
      });
      layouts.append(control);
      return control;
    });
    if (!forSong) body.append(layouts);
    body.append(filters,list);
    filters.hidden = Boolean(view.playlist);
    let storedRows = [];
    let selecting = false, confirming = false, deleting = false;
    const selected = new Map();
    let activeFilter = view.playlist || view.filter === 'ready' ? 'ready' : 'pending';
    const groups = [['pending','未修音'],['ready','已完成作品']];
    const buttons = groups.map(([key,label]) => {
      const control = button(label, () => {
        if (activeFilter !== key) selected.clear();
        activeFilter = key;
        renderRows();
      });
      control.append(takeElement('span','take-count'));
      filters.append(control);
      return control;
    });
    const multi = button('多选', () => {
      selecting = !selecting;
      selected.clear();
      renderRows();
    });
    multi.className = 'take-multi';
    multi.disabled = true;
    filters.append(multi);
    const batch = takeElement('div','take-batch');
    batch.hidden = true;
    const count = takeElement('span','take-batch-count');
    count.setAttribute('role','status');
    const cancel = button('取消', () => {
      confirming = false;
      renderRows();
      remove.focus({preventScroll:true});
    });
    const remove = button('删除所选', async () => {
      if (!selected.size || deleting) return;
      if (!confirming) {
        confirming = true;
        renderRows();
        cancel.focus({preventScroll:true});
        return;
      }
      deleting = true;
      renderRows();
      let removed = 0;
      for (const row of selected.values()) {
        try {
          await deleteRecording(row);
          storedRows = storedRows.filter(item => item.id !== row.id);
          selected.delete(row.id);
          removed++;
        } catch {
          // 保留失败项的选中状态，允许重试。
        }
      }
      deleting = confirming = false;
      if (!selected.size) selecting = false;
      if (list.isConnected && sheet.open) {
        renderRows();
        (selecting ? remove : multi).focus({preventScroll:true});
      }
      toast(selected.size ? '已删除 '+removed+' 条，'+selected.size+' 条删除失败' : '已删除 '+removed+' 条');
    });
    remove.className = 'take-batch-delete';
    batch.append(count,cancel,remove);
    list.before(batch);

    // 长按后会重建列表，抬手产生的点击不能落到新行或批量操作栏上。
    const rowForItem = new WeakMap();
    let hold, held = false;
    function clearHold() {
      clearTimeout(hold?.timer);
      hold = null;
    }
    list.addEventListener('pointerdown', event => {
      clearHold();
      held = false;
      if (selecting || activeFilter !== 'pending' || !event.isPrimary || event.button !== 0) return;
      const item = event.target.closest('.take-row');
      if (!item || !list.contains(item) || item.dataset.state === 'running') return;
      const row = rowForItem.get(item);
      if (!row) return;
      item.setPointerCapture(event.pointerId);
      hold = {id:event.pointerId,x:event.clientX,y:event.clientY,timer:setTimeout(() => {
        clearHold();
        if (!item.isConnected || !sheet.open || sheet.inert || takeState(row) === 'running') return;
        held = true;
        selecting = true;
        selected.set(row.id,row);
        renderRows();
        list.querySelector('.take-selectable[aria-pressed="true"]')?.scrollIntoView({block:'nearest'});
      },500)};
    },true);
    list.addEventListener('pointermove',event => {
      if (hold && Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>10) clearHold();
    });
    for (const name of ['pointerup','pointercancel','lostpointercapture']) {
      list.addEventListener(name,event => { if (hold?.id === event.pointerId) clearHold(); });
    }
    list.addEventListener('click',event => {
      if (!held || !event.detail) return;
      held = false;
      event.preventDefault();
      event.stopPropagation();
    },true);
    list.addEventListener('contextmenu',event => {
      if (activeFilter === 'pending' && event.target.closest('.take-row')) event.preventDefault();
    });
    function updateSelection() {
      batch.hidden = !selecting;
      count.textContent = deleting ? '正在删除录音…' : confirming ? '删除所选 '+selected.size+' 条？' : '已选 '+selected.size+' 条';
      cancel.hidden = !confirming;
      cancel.disabled = deleting;
      remove.disabled = !selected.size || deleting;
      remove.textContent = confirming ? '确认删除' : '删除所选';
    }
    function renderRows() {
      list.replaceChildren();
      const examples = previewRecordingRows();
      const rows = [...storedRows, ...examples]
        .filter(row => !forSong || String(row.songId ?? sourceSong(row).id) === String(view.songId))
        .sort((a,b) => b.created - a.created);
      const subsets = {pending:rows.filter(row => !row.completedFile), ready:rows.filter(row => row.completedFile)};
      const filtered = subsets[activeFilter];
      const latest = !forSong && !selecting && !bySong && activeFilter !== 'ready' ? filtered.find(row => !row.example) || filtered[0] : null;
      groups.forEach(([key], i) => {
        buttons[i].setAttribute('aria-pressed', String(key === activeFilter));
        buttons[i].lastChild.textContent = subsets[key].length;
        buttons[i].disabled = confirming;
      });
      layoutButtons.forEach((control,i) => {
        control.setAttribute('aria-pressed',String(i === Number(bySong)));
        control.disabled = confirming;
      });
      multi.textContent = selecting ? '完成' : '多选';
      multi.setAttribute('aria-pressed',String(selecting));
      multi.disabled = confirming || (!selecting && !filtered.length);
      updateSelection();
      const songGroups = new Map();
      let day;
      const visible = latest ? [latest, ...filtered.filter(row => row !== latest)] : filtered;
      const songKeys = new Map(), songCounts = new Map();
      if (bySong) for (const row of visible) {
        const songId = row.songId ?? sourceSong(row).id;
        const key = songId != null ? 'id:' + songId : 'title:' + row.title?.trim();
        songKeys.set(row,key);
        songCounts.set(key,(songCounts.get(key) || 0)+1);
      }
      for (const row of visible) {
        const key = songKeys.get(row);
        const grouped = songCounts.get(key)>1;
        const label = recordingDate(row.created);
        const featured = row === latest;
        let parent = list;
        if (grouped) {
          const title = row.title?.trim() || '未命名歌曲';
          let group = songGroups.get(key);
          if (!group) {
            const section = takeElement('section','take-song-group');
            const heading = takeElement('h3','take-song-title');
            const count = takeElement('span','take-count');
            heading.append(takeElement('strong','',title),count);
            section.append(heading);
            list.append(section);
            group = {section,count,total:0};
            songGroups.set(key,group);
          }
          group.count.textContent = ++group.total + ' 条录音';
          parent = group.section;
        } else if (!bySong && !featured && day !== label) {
          list.append(takeElement('h3','take-day',label));
          day = label;
        }
        const returnToList = () => {
          const scroll = sheet.scrollTop;
          return () => recordingsSheet({...view, filter:activeFilter, scroll, id:row.id});
        };
        const item = button('', async () => {
          if (selecting) {
            if (selected.has(row.id)) selected.delete(row.id);
            else selected.set(row.id,row);
            item.setAttribute('aria-pressed',String(selected.has(row.id)));
            updateSelection();
            return;
          }
          const back = returnToList();
          if (row.completedFile) {
            try {
              if (native) await playCompletedWork(row);
              else {
                const file = await loadCompletedWork(row);
                if (item.isConnected && sheet.open && !sheet.inert) await playCompletedWork(row,file);
              }
            } catch (error) {
              toast(error.message || '作品读取失败');
            }
          }
          else openRecording(row, back, forSong && (id => recordingsSheet({...view, filter:'ready', id})));
        });
        item.className = 'take-row';
        rowForItem.set(item,row);
        item.dataset.take = row.id;
        const state = takeState(row);
        item.dataset.state = state;
        const copy = takeElement('span','take-copy');
        copy.append(takeElement('strong','take-name',grouped ? (row.work?.title || label + ' ' + takeTime(row.created)) : (row.work?.title || row.title)));
        const meta = takeElement('span','take-meta');
        const stamp = (featured || bySong ? label + ' ' : '') + takeTime(row.created);
        meta.textContent = [grouped ? (row.work?.title ? label + ' ' + takeTime(row.created) : '') : stamp, row.useRealStems ? '整首示例' : '', time(row.duration)].filter(Boolean).join(' · ');
        copy.append(meta);
        const cue = takeElement('span','take-cue',takeActions[state]);
        cue.append(uiIcon('back'));
        if (featured) {
          item.classList.add('take-feature');
          copy.prepend(takeElement('span','take-latest','最新录音'));
          copy.append(cue);
          const backdrop = takeElement('span','take-stage-backdrop');
          backdrop.setAttribute('aria-hidden','true');
          backdrop.append(takeArtwork(row));
          item.append(backdrop,copy,takeArtwork(row,true));
        } else {
          item.append(takeArtwork(row),copy);
          if (!row.completedFile && !selecting) item.append(cue);
        }
        item.setAttribute('aria-label',[featured ? '最新录音' : '',row.work?.title || row.title,grouped && !row.work?.title ? label + ' ' + takeTime(row.created) : '',meta.textContent,recordingLabels[state],selecting ? '' : row.completedFile ? '播放' : takeActions[state]].filter(Boolean).join('，'));
        if (selecting) {
          item.classList.add('take-selectable');
          item.setAttribute('aria-pressed',String(selected.has(row.id)));
          item.disabled = confirming || state === 'running';
          const check = takeElement('span','take-selection-mark');
          check.setAttribute('aria-hidden','true');
          item.append(check);
        }
        if (['completed','ready','running','failed','unavailable','mixed'].includes(state)) {
          meta.append(takeElement('span','take-meta-state',recordingLabels[state]));
        }
        if (row.completedFile && !selecting) {
          const entry = takeElement('div','take-completed-row');
          const more = songMoreButton((row.work?.title || row.title)+'作品操作',
            event => completedRecording(row,event.currentTarget,returnToList()));
          entry.append(item,more);
          parent.append(entry);
        } else parent.append(item);
      }
      if (!visible.length) {
        const empty = takeElement('div','take-empty');
        empty.append(takeArtwork({index:0},true), takeElement('strong','',rows.length ? '这里暂时没有录音' : forSong ? '这首歌还没有录音' : '还没有录音'),
          takeElement('span','take-meta',view.playlist ? '保存后，作品会出现在这里。' : rows.length ? '切换到「' + (activeFilter === 'ready' ? '未修音' : '已完成作品') + '」查看其他录音。' : '在 K 歌页完成一次跟唱，录音就会出现在这里。'));
        list.append(empty);
      }
    }
    onRecordingChange = (id, changes) => {
      const row = storedRows.find(item => item.id === id);
      if (row) Object.assign(row, changes);
      renderRows();
    };
    try {
      if (!native) await browserLibraryReady;
      const rows = await storedRecordings();
      if (!list.isConnected || !sheet.open) return;
      if (!rows) throw Error();
      storedRows = rows;
      renderRows();
      if (view.id) {
        const previous = [...list.querySelectorAll('.take-row')].find(item => item.dataset.take === String(view.id));
        (previous || (view.playlist ? layoutButtons[Number(bySong)] : buttons[0])).focus({preventScroll:true});
        if (view.scroll != null) sheet.scrollTop = view.scroll;
        else previous?.scrollIntoView({block:'nearest'});
      }
    } catch {
      if (list.isConnected && sheet.open) {
        renderRows();
        list.querySelector('.take-empty')?.remove();
        info(list,'录音列表读取失败，请重新打开。');
      }
    }
  }
  function takeDetailBackdrop(row) {
    const backdrop = takeElement('div','take-detail-backdrop');
    backdrop.setAttribute('aria-hidden','true');
    backdrop.append(takeArtwork(row));
    sheet.before(backdrop);
    return backdrop;
  }
  function takeHeading(body,row) {
    const deck = takeElement('section','take-deck');
    const header = takeElement('header','take-heading');
    const meta = takeElement('div','take-meta',
      [row.useRealStems ? '整首示例' : '',recordingDate(row.created) + ' ' + takeTime(row.created),time(row.duration)].filter(Boolean).join(' · '));
    const editor = takeElement('div','take-cover-editor');
    const toggle = button('',() => native ? changeCover('pick') : file.click());
    toggle.className = 'take-cover-toggle';
    toggle.setAttribute('aria-label','更换封面');
    const backdrop = takeDetailBackdrop(row);
    function refreshArtwork(updateBackdrop = true) {
      toggle.replaceChildren(takeArtwork(row),takeElement('span','take-cover-caption','换封面'));
      if (updateBackdrop && backdrop.isConnected) backdrop.replaceChildren(takeArtwork(row));
    }
    refreshArtwork(false);
    const actions = takeElement('div','take-cover-actions');
    const reset = button('恢复默认', () => changeCover(''));
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/jpeg,image/png,image/webp';
    file.hidden = true;
    file.onchange = () => {
      const photo = file.files[0];
      file.value = '';
      if (photo) changeCover('pick',photo);
    };
    const status = takeElement('span','take-cover-status');
    status.setAttribute('role','status');
    actions.append(toggle,reset);
    editor.append(actions,file,status);
    reset.disabled = !row.customCover;
    let busy = false;
    async function changeCover(value, photo) {
      if (busy) return;
      busy = true;
      const controls = [toggle,reset];
      controls.forEach(control => { control.disabled = true; });
      status.textContent = '正在更换封面…';
      try {
        let blob;
        if (native) {
          if (value === 'pick') {
            value = await request('recordPickCover',{id:row.id});
            if (value == null) { status.textContent = ''; return; }
          } else await request('recordSetCover',{id:row.id,cover:value});
        } else {
          if (photo) {
            blob = await (await import('./recording-cover.js')).makeCover(photo);
            if (!editor.isConnected || !sheet.open) return;
            value = 'photo:' + crypto.randomUUID();
          }
          if (row.example) {
            const key='karaoke-cover:'+(row.draftId || row.id);
            if (blob) {
              const bytes=new Uint8Array(await blob.arrayBuffer());
              const parts=[];
              for(let i=0;i<bytes.length;i+=8192) parts.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
              localStorage.setItem(key,btoa(parts.join('')));
            } else localStorage.removeItem(key);
            row.coverBlob = blob;
          } else await (await import('./recorded-songs.js')).saveCover(row.id,value,blob);
        }
        row.customCover = value;
        onRecordingChange?.(row.id,{customCover:value});
        if (editor.isConnected && sheet.open) {
          refreshArtwork();
          toggle.focus({preventScroll:true});
          toast(value ? '封面已更换' : '已恢复默认封面');
        }
        status.textContent = '';
      } catch (error) {
        status.textContent = error instanceof DOMException ? '封面保存失败，请检查可用空间。' : error.message || '封面保存失败，请重试。';
        if (editor.closest('[hidden]')) toast(status.textContent);
      } finally {
        busy = false;
        controls.forEach(control => { control.disabled = false; });
        reset.disabled = !row.customCover;
      }
    }
    const copy = takeElement('div','take-identity');
    const source = sourceSong(row);
    const credits = [row.artist || source.artist,row.album || source.album].filter(Boolean).join(' · ');
    const artist = takeElement('div','take-artist',credits ? '原曲 · ' + credits : '原曲');
    copy.append(takeElement('h3','',row.title || source.title),artist,meta);
    header.append(takeArtwork({...row,customCover:''}),copy);
    deck.setAttribute('aria-label','原曲信息');
    deck.append(header);
    body.append(deck);
    return editor;
  }
  function recordingEditors(body, sound, pause, refreshLyrics) {
    const nav = takeElement('nav','take-editor-nav');
    nav.setAttribute('aria-label','录音编辑页面');
    const details = takeElement('section','take-info-page');
    details.hidden = true;
    const indicator = takeElement('span','take-editor-indicator');
    indicator.setAttribute('aria-hidden','true');
    const indicatorTransform = progress =>
      'translateX(calc((100% + var(--take-editor-gap)) * '+progress+'))';
    let swipe;
    let finishTransition;
    const select = info => {
      if (info) pause?.();
      else refreshLyrics();
      sound.hidden = info;
      details.hidden = !info;
      audioButton.setAttribute('aria-pressed',String(!info));
      infoButton.setAttribute('aria-pressed',String(info));
      indicator.style.transform = indicatorTransform(Number(info));
    };
    const choose = info => {
      if (swipe?.incoming) return;
      finishTransition?.();
      select(info);
    };
    const audioButton = button('编辑声音',() => choose(false));
    const infoButton = button('歌曲信息',() => choose(true));
    nav.append(indicator,audioButton,infoButton);
    body.append(nav,sound,details);
    const swipeTabPosition = (toInfo,progress) => toInfo ? progress : 1-progress;
    body.onpointerdown = event => {
      if (!nav.isConnected || sheet.dataset.title !== '录音详情' || !event.isPrimary || event.button !== 0 ||
          event.target.closest('button,input,textarea,select,label,a,[contenteditable]')) return;
      finishTransition?.();
      swipe = {id:event.pointerId,x:event.clientX,y:event.clientY};
    };
    body.onpointermove = event => {
      if (swipe?.id !== event.pointerId) return;
      const x = event.clientX-swipe.x, y = event.clientY-swipe.y;
      if (!swipe.incoming) {
        if (Math.max(Math.abs(x),Math.abs(y)) < 8) return;
        const toInfo = details.hidden;
        if (Math.abs(x) < Math.abs(y)*1.5 || (toInfo ? x >= 0 : x <= 0)) {
          swipe = null;
          return;
        }
        const incoming = toInfo ? details : sound;
        const outgoing = toInfo ? sound : details;
        const width = outgoing.offsetWidth;
        Object.assign(swipe,{incoming,outgoing,toInfo,width,
          scale:width/outgoing.getBoundingClientRect().width,direction:toInfo ? -1 : 1});
        body.classList.add('take-swipe-active');
        incoming.classList.add('take-swipe-preview');
        incoming.inert = true;
        incoming.hidden = false;
        incoming.style.top = nav.offsetTop+nav.offsetHeight+'px';
        body.setPointerCapture(event.pointerId);
      }
      const {incoming,outgoing,toInfo,width,scale,direction} = swipe;
      swipe.distance = Math.min(width,Math.max(0,x*scale*direction));
      outgoing.style.transform = 'translateX('+swipe.distance*direction+'px)';
      incoming.style.transform = 'translateX('+(swipe.distance-width)*direction+'px)';
      indicator.style.transform = indicatorTransform(swipeTabPosition(toInfo,swipe.distance/width));
    };
    function endSwipe(event) {
      if (swipe?.id !== event.pointerId) return;
      const {incoming,outgoing,toInfo,width,distance,direction} = swipe;
      swipe = null;
      if (!incoming) return;
      const commit = event.type === 'pointerup' && distance >= width*.25;
      const destination = commit ? width : 0;
      const animations = [];
      const finish = () => {
        if (finishTransition !== finish) return;
        finishTransition = null;
        for (const animation of animations) animation.cancel();
        for (const page of [incoming,outgoing]) page.style.removeProperty('transform');
        incoming.style.removeProperty('top');
        incoming.classList.remove('take-swipe-preview');
        incoming.inert = false;
        body.classList.remove('take-swipe-active');
        if (commit && nav.isConnected) select(toInfo);
        else {
          incoming.hidden = true;
          indicator.style.transform = indicatorTransform(Number(!toInfo));
        }
      };
      finishTransition = finish;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        finish();
        return;
      }
      const timing = {duration:220,easing:'cubic-bezier(.22,.8,.25,1)',fill:'forwards'};
      const targets = [
        [outgoing,'translateX('+destination*direction+'px)'],
        [incoming,'translateX('+(destination-width)*direction+'px)'],
        [indicator,indicatorTransform(swipeTabPosition(toInfo,destination/width))]
      ];
      for (const [element,transform] of targets) {
        animations.push(element.animate([{transform:element.style.transform},{transform}],timing));
      }
      animations[0].onfinish = finish;
    }
    body.onpointerup = endSwipe;
    body.onpointercancel = endSwipe;
    body.onlostpointercapture = endSwipe;
    select(false);
    return details;
  }
  function recordingSourceLyrics(row) {
    if (row.example && !row.useRealStems) {
      const duration = Math.min(8,row.duration);
      const lines = Array.from({length:Math.ceil(duration/previewBeatSeconds)},(_,i) =>
        ({time:i*previewBeatSeconds,text:'第 '+(i+1)+' 拍'}));
      return {duration,lines,shift:0};
    }
    const song = sourceSong(row);
    // 旧安卓录音的歌词快照已包含录制时的偏移。
    if (row.sourceLyrics?.length && (!row.example || !song.lyric?.length)) {
      return {duration:song.duration,lines:row.sourceLyrics,shift:Number(row.sourceLyricOffset) || 0};
    }
    return {duration:song.duration,lines:song.lyric || [],shift:Number(song.lyricOffset) || 0};
  }
  function takeMetadataFields(container,row,coverEditor,isSong=false) {
    const body = takeElement('section','take-work-form');
    const identity = takeElement('div','take-work-identity');
    identity.append(coverEditor);
    body.append(identity);
    container.append(body);
    const source = sourceSong(row);
    const fields = {};
    for (const [key,label] of [['title','歌名'],['artist','歌手'],['album','专辑'],['genre','流派']]) {
      const initial = key === 'artist' && !isSong ? '' : row[key] ?? source[key] ?? '';
      const field = input(key==='title' || key==='artist' ? identity : body,label,row.work?.[key] ?? initial);
      field.maxLength = 200;
      field.placeholder = key==='title' ? '填写歌名' : key==='artist' && !isSong ? '填写你的名字' : '选填';
      fields[key] = field;
    }
    return {body,fields};
  }
  function workOptions(title, name, options, selected) {
    const group = takeElement('fieldset','take-export-'+name);
    const choices = takeElement('div','take-export-choices');
    group.append(takeElement('legend','',title),choices);
    for (const [value,caption] of options) {
      const label = takeElement('label','');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'work-export-'+name;
      radio.value = value;
      radio.checked = value === selected;
      label.append(radio,document.createTextNode(caption));
      choices.append(label);
    }
    return group;
  }

  function renderWorkFields(container,row,{getTrack,showCorrection},editor,more,backingUrl,player,trimSource,timeline,lyricTools,onPublished) {
    const {getTrim,isDenoised}=player;
    const versionGroup = workOptions('人声版本','version',[['voice','原声版'],['tuned','AI 修音版']],
      row.hasCorrection ? 'tuned' : 'voice');
    const tuned = versionGroup.querySelector('input[value="tuned"]');
    const prepare = button('AI 修音版',showCorrection);
    const hint = takeElement('small','');
    prepare.append(hint);
    prepare.setAttribute('aria-haspopup','dialog');
    tuned.parentElement.after(prepare);
    function refreshVersion() {
      const available = row.hasCorrection;
      if (available && tuned.disabled && !versionGroup.disabled) tuned.checked = true;
      tuned.disabled = !available;
      tuned.parentElement.hidden = !available;
      prepare.hidden = available;
      prepare.disabled = !canCorrect(row);
      hint.textContent = prepare.disabled ? '缺少参考' : takeState(row) === 'running' ? '查看进度' : '去修音';
    }
    const formats = ['wav','mp3','flac'];
    const formatKey = 'karaoke-work-export-format';
    const savedFormat = localStorage.getItem(formatKey);
    const formatGroup = workOptions('生成格式','format',formats.map(format => [format,format.toUpperCase()]),
      formats.includes(savedFormat) ? savedFormat : 'wav');
    formatGroup.onchange = event => localStorage.setItem(formatKey,event.target.value);
    const saveLabel = '保存作品';
    const {body,fields} = takeMetadataFields(container,row,editor);
    const draftKey = row.example ? 'karaoke-work:'+(row.draftId || row.id) : null;
    const recordingDuration = row.example && !row.useRealStems ? Math.min(8,row.duration) : row.duration;
    const fullRange = {start:0,end:recordingDuration};
    const sourceCues = () => lyricTools.sourceLyricCues(recordingSourceLyrics(row),timeline);
    const legacyText = row.work?.lyrics || '';
    const legacyRange = row.work?.lyricsTrim || row.work?.trim || fullRange;
    const legacyTimed = parseSongLyrics(legacyText).filter(cue => cue.text);
    let edits = row.work?.lyricEdits;
    const draftEdits = () => edits ?? (legacyTimed.length ? legacyTimed :
      lyricTools.legacyLyricEdits(legacyText,legacyRange,sourceCues()));
    const draftCues = () => lyricTools.mergeLyricEdits(sourceCues(),draftEdits());
    addTakeLyricsEditor(more, () => lyricTools.cuesInRange(draftCues(),getTrim?.() || fullRange), (_,rows) => {
      const range = getTrim?.() || fullRange;
      edits = lyricTools.mergeLyricEdits(draftEdits(),lyricTools.collectLyricEdits(rows,range.start));
      autoSave();
      player.refreshLyrics();
    });
    const exportArea=takeElement('section','take-management');
    exportArea.append(versionGroup,formatGroup);
    container.append(exportArea,more);
    const feedback=takeElement('p','take-meta');
    feedback.setAttribute('role','status');
    let pendingSave=Promise.resolve();
    function persist() {

      const work=Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value.trim()]));
      work.lyricEdits = draftEdits();
      work.lyrics = lyricTools.cuesInRange(draftCues(),getTrim?.() || fullRange)
        .map(cue => cue.text).filter(Boolean).join('\n').slice(0,takeLyricLimit);
      if (getTrim) work.trim=getTrim();
      if (row.useRealStems) work.fullSongTimeline=true;
      row.work=work;
      if (draftKey) {
        localStorage.setItem(draftKey,JSON.stringify(work));
        return Promise.resolve(work);
      }
      pendingSave=pendingSave.catch(()=>{}).then(async()=>{
        await saveRecordingWork(row,work);
        return work;
      });
      return pendingSave;
    }
    async function autoSave(){
      try {
        await persist();
      } catch(e) { toast(e.message || '资料保存失败'); }
    }
    body.addEventListener('input',event=>{
      if (Object.values(fields).includes(event.target)) autoSave();
    });
    trimSource?.addEventListener('take-trim-change',autoSave);
    const publish=action(exportArea,saveLabel,async()=>{
      const format = formatGroup.querySelector(':checked').value;
      const denoise = isDenoised();
      const track = getTrack(tuned.checked,denoise);
      versionGroup.disabled = formatGroup.disabled = publish.disabled = true;
      publish.textContent='正在生成音乐文件…';
      try {
        feedback.textContent='正在准备音乐文件…';
        const work=await persist();
        if (!work.title) {
          fields.title.focus();
          throw Error('请填写歌名');
        }
        const {coverJpeg,waveTags,renderWave}=await import('./work-export.js');
        let picture;
        if (row.customCover?.startsWith('photo:')) {
          picture=native ? await coverJpeg('/recording-cover/'+encodeURIComponent(row.id)+'/'+encodeURIComponent(row.customCover.slice(6))) :
            row.example ? row.coverBlob : await (await import('./recorded-songs.js')).loadCover(row.id);
          if (!picture) throw Error('自定义封面读取失败，请重新选择封面。');
        } else {
          const url=row.customCover ? '' : originalArt(row);
          try { picture=await coverJpeg(url,sleeveIndex(row)); }
          catch { picture=await coverJpeg('',sleeveIndex(row)); }
        }
        const delay = backingUrl && track.key !== 'mix' ? Math.max(0,Number(row.delay) || 0) : 0;
        const range = work.trim || {start:Math.min(delay,Math.max(0,recordingDuration-1/44100)),end:recordingDuration};
        // 预生成的混音按录音位置和校正量读取伴奏，和直接保存时的重采样不同。
        const mixSettings = row.mixSettings;
        const mixOffset = track.key === 'mix' && (mixSettings?.musicGain ?? 1) > 0
          ? time => timeline.songTime(time) - (Number(row.offset) || 0) - (mixSettings?.offsetMs || 0)/1000
          : undefined;
        const {lyricEdits: draftLyrics, ...metadata} = work;
        const cues = lyricTools.mergeLyricEdits(sourceCues(),draftLyrics);
        const lyricCues = lyricTools.completedLyricCues(cues,range,mixOffset,takeLyricLimit);
        const completedWork = {...metadata,lyricCues,lyrics:lyricCues.map(cue => cue.text).filter(Boolean).join('\n'),denoise};
        const tags=await waveTags(completedWork,picture);
        const name=work.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').slice(0,100)+'.'+format;
        if (native) {
          const parts=[];
          for(let i=0;i<tags.length;i+=8192) parts.push(String.fromCharCode(...tags.subarray(i,i+8192)));
          const id=await request('recordPublish',{id:row.id,kind:track.key,name,work:completedWork,
            includeBacking:Boolean(backingUrl),tags:btoa(parts.join(''))});
          if (publish.isConnected && sheet.open) {
            if (onPublished) await onPublished(id);
            else await recordingsSheet({filter:'ready',id});
          }
          return;
        } else {
          const wave = await renderWave(track.audio,backingUrl,row,tags,work.trim,completedWork.denoise);
          let file = wave;
          if (format !== 'wav') {
            const response = await fetch('/dev-local/export-audio',{
              method:'POST',headers:{'X-Karaoke-Export':format},body:wave
            });
            if (!response.ok) throw Error('格式转换失败，请重试或选择 WAV。');
            file = await response.blob();
          }
          const id = crypto.randomUUID();
          const duration = work.trim ? work.trim.end-work.trim.start :
            recordingDuration - (backingUrl ? Math.min(Math.max(row.delay || 0,0),recordingDuration) : 0);
          await (await import('./recorded-songs.js')).saveTake({
            id, title:work.title, songId:row.songId, created:Date.now(), duration,
            completedFile:name, customCover:picture ? 'photo:saved' : '', work:completedWork
          },file,picture);
          if (publish.isConnected && sheet.open) {
            if (onPublished) await onPublished(id);
            else await recordingsSheet({filter:'ready',id});
          }
          return;
        }
      } catch(e) {
        const message=e.message || '生成歌曲失败，请重试。';
        feedback.textContent=message;
      }
      finally {
        publish.textContent=saveLabel;
        versionGroup.disabled = formatGroup.disabled = publish.disabled = false;
      }
    });
    publish.classList.add('take-work-export');
    exportArea.append(feedback);
    return refreshVersion;
  }
  async function requestDesktopCorrection(row,voice,signal) {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    let pollTimer;
    async function poll() {
      try {
        const response = await fetch('/dev-local/diff-pitcher/progress/'+id,{signal:controller.signal,cache:'no-store'});
        if (response.ok) {
          const progress = await response.json();
          if (!controller.signal.aborted) updateCorrectionProgress(row.id,progress);
        }
      } catch {
        // A progress read can race startup or completion of the WAV request.
      }
      if (!controller.signal.aborted) pollTimer = setTimeout(poll,750);
    }
    const stopWorker = () => {
      fetch('/dev-local/diff-pitcher/cancel/'+id, {
        method:'POST',headers:{'X-Karaoke-Diff-Pitcher':'1'}
      }).then(response => {
        if (!response.ok) toast('已停止接收结果，本机任务可能仍在运行');
      }).catch(() => toast('未能确认本机修音已停止'));
    };
    signal.addEventListener('abort',stopWorker,{once:true});
    pollTimer = setTimeout(poll,350);
    try {
      const response = await fetch('/dev-local/diff-pitcher', {
        method:'POST',
        headers:{
          'X-Karaoke-Diff-Pitcher':'1',
          'X-Karaoke-Job':id,
          'X-Karaoke-Reference':row.referenceUrl,
          'X-Karaoke-Rate':String(row.rate || 1),
          'X-Karaoke-Offset':String(Math.max(0,(row.offset || 0) - (row.delay || 0) * (row.rate || 1)))
        },
        signal,body:voice
      });
      if (response.status === 409) throw Error('已有录音正在修音，请稍后重试。');
      if (!response.ok || response.headers.get('Content-Type') !== 'audio/wav')
        throw Error('请检查参考人声、录音时长和本机推理环境后重试。');
      return await response.blob();
    } finally {
      signal.removeEventListener('abort',stopWorker);
      controller.abort();
      clearTimeout(pollTimer);
    }
  }
  async function cancelTakeCorrection(id) {
    const job = correctionJobs.get(id);
    if (!job || job.cancelling || job.saving) return;
    job.cancelling = true;
    onCorrectionProgress?.(id);
    if (!native) {
      job.controller.abort();
      return;
    }
    const accepted = await perform('recordCancel',{id});
    if (!accepted && correctionJobs.get(id) === job) {
      job.cancelling = false;
      onCorrectionProgress?.(id);
      if (accepted === false) toast('任务状态已变化，请稍后重试');
    }
  }
  async function runTakeCorrection(row, voice, store) {
    if (correctionJobs.has(row.id)) return;
    const job = {row, controller:new AbortController()};
    correctionJobs.set(row.id, job);
    renderPreparationQueue();
    onRecordingChange?.(row.id, {});
    let changes, corrected;
    try {
      if (native) {
        const correctionVersion = await request('recordCorrect',{id:row.id});
        changes = {correctionVersion, hasCorrection:true, correctionError:''};
        corrected = recordingAudio({...row,correctionVersion},'tuned');
      } else if (row.example) {
        const steps = 100; // 示例约 20 秒，真实任务使用模型上报的进度。
        for (let step = 1; step <= steps; step++) {
          await new Promise(resolve => setTimeout(resolve,200));
          job.controller.signal.throwIfAborted();
          updateCorrectionProgress(row.id,{processed:step,total:steps});
        }
        corrected = row.useRealStems && row.referenceUrl ? voice : previewAudioBlob(row.index + 1, Math.min(row.duration, 8));
        changes = {example:'ready',hasCorrection:true,correctionError:''};
      } else {
        corrected = await requestDesktopCorrection(row,voice,job.controller.signal);
        job.controller.signal.throwIfAborted();
        job.saving = true;
        onCorrectionProgress?.(row.id);
        const total = correctionJobs.get(row.id).progress?.total ?? row.duration;
        updateCorrectionProgress(row.id,{processed:total,total});
        await store.saveCorrection(row.id, corrected);
      }
      changes ??= {hasCorrection:true, correctionError:''};
    } catch (error) {
      corrected = null;
      if (job.controller.signal.aborted || error.message === '已取消修音') {
        changes = {};
        toast('已取消修音');
      } else {
        changes = {correctionError:error instanceof TypeError ? '无法连接本机修音服务，请检查连接后重试。' :
          error instanceof DOMException ? '修音结果保存失败，请检查浏览器存储空间。' : error.message || '修音失败，请重试。'};
        if (!native && !row.example) {
          try { await store.saveCorrection(row.id, null, changes.correctionError); }
          catch { toast('修音状态未能保存到浏览器'); }
        }
      }
    } finally {
      correctionJobs.delete(row.id);
      renderPreparationQueue();
    }
    Object.assign(row, changes);
    onRecordingChange?.(row.id, changes, corrected);
  }
  async function playCompletedWork(row, file) {
    if (native) {
      if (await perform('recordPlay',{id:row.id,kind:'work'}) !== null) { sheet.close(); navigate('music'); }
      return;
    }
    const previous = playingWork;
    const work = row.work;
    playingWork = {
      id: 'work:'+row.id, recordingId: row.id,
      title: work?.title || row.title, artist: work?.artist, album: work?.album,
      cover: originalArt(row), duration: row.duration,
      lyric: work?.lyricCues || [], lyricPlain: work?.lyrics || '',
      url: URL.createObjectURL(file)
    };
    const result = await perform('play',{id:playingWork.id,queue:[playingWork.id]});
    if (previous) URL.revokeObjectURL(previous.url);
    if (result !== null) {
      sheet.close();
      navigate('music');
    }
  }

  const takeLyricLimit = 20000;

  function addTakeLyricsEditor(container, getText, onInput) {
    const cueTimes = new WeakMap();
    const lyricList = takeElement('div','take-lyric-list');
    function appendSentence(text, after, time = cueTimes.get(after?.lastChild)) {
      const row = takeElement('label','take-lyric-row');
      const number = takeElement('span','');
      const field = document.createElement('textarea');
      field.rows = 1;
      field.enterKeyHint = 'next';
      field.placeholder = '填写歌词';
      field.value = text;
      cueTimes.set(field,time);
      row.append(number,field);
      if (after) after.after(row);
      else lyricList.append(row);
      return field;
    }
    function numberSentences() {
      [...lyricList.children].forEach((row,i) => {
        row.firstChild.textContent = String(i+1).padStart(2,'0');
        row.lastChild.setAttribute('aria-label','第'+(i+1)+'句歌词');
      });
    }
    function limitSentence(field) {
      const length = [...lyricList.children].reduce((sum,row) => sum+row.lastChild.value.length+1,-1);
      field.maxLength = Math.max(0,takeLyricLimit-length+field.value.length);
    }
    lyricList.onfocusin = event => limitSentence(event.target);
    const lyricsDialog = takeElement('dialog','take-correct-window take-lyrics-window');
    lyricsDialog.setAttribute('aria-label','修改歌词');
    lyricsDialog.setAttribute('aria-modal','true');
    const lyricsShade = takeElement('div','take-correct-shade');
    lyricsShade.append(lyricsDialog);
    const done = button('完成', () => lyricsDialog.close());
    done.className = 'take-run';
    const heading = takeElement('header','take-lyric-heading');
    heading.append(takeElement('h3','','修改歌词'),done);
    lyricsDialog.append(heading,lyricList);
    const editLyrics = action(container,'修改歌词',() => {
      lyricList.replaceChildren();
      const content = getText();
      if (Array.isArray(content) && content.length) {
        for (const cue of content) {
          for (const line of cue.text.split(/\r?\n/)) appendSentence(line,null,cue.time);
        }
      } else {
        const plain = typeof content === 'string' ? content : '';
        for (const line of plain.slice(0,takeLyricLimit).split(/\r?\n/)) appendSentence(line);
      }
      numberSentences();
      sheet.parentElement.append(lyricsShade);
      sheet.inert = true;
      lyricsDialog.show();
      lyricList.scrollTop = 0;
      done.focus({preventScroll:true});
    });
    editLyrics.classList.add('take-edit-lyrics');
    editLyrics.setAttribute('aria-haspopup','dialog');
    lyricsDialog.onclose = () => {
      if (lyricsDialog.open) return;
      lyricsShade.remove();
      if (!appRoot.querySelector('.take-correct-window[open]')) sheet.inert = false;
      if (sheet.open && editLyrics.isConnected) editLyrics.focus({preventScroll:true});
    };
    lyricsShade.onclick = event => {
      if (event.target === lyricsShade) lyricsDialog.close();
    };
    lyricsDialog.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        lyricsDialog.close();
      }
      if (event.key === 'Enter' && !event.isComposing && event.target.matches('textarea')) {
        event.preventDefault();
        const row = event.target.parentElement;
        if (row.nextElementSibling) row.nextElementSibling.lastChild.focus();
        else if (event.target.value && event.target.maxLength > event.target.value.length) {
          const next = appendSentence('',row);
          numberSentences();
          next.focus();
        } else done.focus();
      }
      if (event.key === 'Tab') {
        const last = lyricList.lastElementChild.lastChild;
        if ((event.shiftKey && event.target === done) || (!event.shiftKey && event.target === last)) {
          event.preventDefault();
          (event.shiftKey ? last : done).focus();
        }
      }
      event.stopPropagation();
    };
    lyricList.addEventListener('input',event => {
      const field = event.target;
      const lines = field.value.split('\n');
      if (lines.length > 1) {
        field.value = lines.shift();
        let last = field;
        for (const line of lines) last = appendSentence(line,last.parentElement);
        numberSentences();
        last.focus();
      }
      const rows = [...lyricList.children].map(row => ({
        text:row.lastChild.value,time:cueTimes.get(row.lastChild)
      }));
      onInput(rows.map(row => row.text).join('\n').trim(),rows);
    });
  }

  function editCompletedWork(row, back) {
    editMediaInformation(row,back,async work=>{
      if (row.example) localStorage.setItem('karaoke-work:'+row.id,JSON.stringify(work));
      else await saveRecordingWork(row,work);
      row.work = work;
    });
  }

  function editMediaInformation(row,back,saveInformation,isSong=false) {
    const body = recordingPage(isSong?'修改歌曲信息':'修改基本信息',back,isSong?'返回曲库':'返回作品列表');
    if (!isSong) takeDetailBackdrop(row);
    const infoPage = takeElement('section','take-info-page');
    body.append(infoPage);
    const artwork = takeArtwork(row);
    artwork.classList.add('take-work-artwork');
    const {body:form,fields} = takeMetadataFields(infoPage,row,artwork,isSong);
    const actions = takeElement('section','take-management');
    infoPage.append(actions);
    const feedback = takeElement('p','take-meta');
    feedback.setAttribute('role','status');
    let lyrics = row.work?.lyrics ?? '';
    let lyricCues = row.work?.lyricCues;
    addTakeLyricsEditor(actions, () => lyricCues?.length ? lyricCues : lyrics, (value, rows) => {
      lyrics = value;
      if (lyricCues) {
        const cues = new Map();
        for (const {time,text} of rows) {
          if (!Number.isFinite(time) || !text.trim()) continue;
          cues.set(time,[cues.get(time),text.trim()].filter(Boolean).join('\n'));
        }
        lyricCues = [...cues].map(([time,text]) => ({time,text}));
      }
    });
    const saveButton = action(actions,'保存',async () => {
      const work = {...row.work,lyrics,lyricCues};
      for (const [key,field] of Object.entries(fields)) work[key] = field.value.trim();
      if (!work.title) {
        feedback.textContent = '请填写歌名';
        fields.title.focus();
        return;
      }
      saveButton.disabled = true;
      try {
        await saveInformation(work);
        if (form.isConnected && sheet.open) back();
      } catch {
        feedback.textContent = '保存失败，请重试。';
        saveButton.disabled = false;
      }
    });
    saveButton.classList.add('take-work-export');
    actions.append(feedback);
    if (isSong && hasPlayableAccompaniment(row)) {
      for (const [kind,label,url] of [
        ['accompaniment','导出伴奏',row.accompaniment?.url],
        ['vocals','导出人声',row.accompaniment?.vocalsUrl]
      ]) {
        if (!native && !url) continue;
        action(actions,label,async()=>{
          if (native) return perform('separationExport',{id:row.id,kind});
          try {
            const response=await fetch(url);
            if (!response.ok) throw Error();
            const audio=await response.blob();
            download(songTitle(row)+'-'+label.slice(2)+(audio.type==='audio/mpeg'?'.mp3':'.wav'),audio);
          } catch { toast('音轨读取失败，请重试'); }
        });
      }
    }
  }

  async function editSongInformation(song){
    const close=()=>sheet.close();
    const currentId=player.song?.sourceSongId||player.song?.id;
    let lines=song.lyric ?? (currentId===song.id ? player.lyric : null);
    if(native&&!lines?.length&&currentId!==song.id){
      const panel=openTool('修改歌曲信息');
      info(panel,'正在读取歌曲信息…');
      const data=await perform('tagRead',{id:song.id});
      if(!sheet.open||!panel.isConnected||sheet.dataset.title!=='修改歌曲信息')return;
      const raw=data?.lyrics||'';
      lines=parseSongLyrics(raw);
      if(!lines.length&&raw.trim())lines=raw.trim().split(/\r?\n/).map(text=>({text}));
    }
    lines=lines||[];
    const originalText=lines.map(line=>line.text).join('\n');
    editMediaInformation({...song,sourceCover:song.cover,work:{lyrics:originalText}},close,work=>{
      const {lyrics,...fields}=work;
      const edits={...songInformation(song.id),...fields};
      if(lyrics!==originalText){
        const sentences=lyrics?lyrics.split('\n'):[];
        const lastTime=lines.at(-1)?.time??0;
        const timedLines=lines.at(-1)?.time==null?0:lines.length;
        const step=Math.max(0,((song.duration||0)-lastTime)/Math.max(1,sentences.length-timedLines));
        edits.lyric=sentences.map((text,index)=>{
          const previous=lines[index];
          if(previous?.text===text&&previous.time!=null)return previous;
          return {text,time:previous?.time??lastTime+step*(index-Math.max(0,timedLines-1))};
        });
      }
      localStorage.setItem('karaoke-song-info:'+song.id,JSON.stringify(edits));
      Object.assign(song,edits);
      const current=tracks.find(track=>track.id===song.id);
      if(current)Object.assign(current,edits);
      if(native){
        if((player.song?.sourceSongId||player.song?.id)===song.id)applyState(player);
      }else if(activeId===song.id){
        if(edits.lyric)fileAudio._lyric=edits.lyric;
        browserState();
      }
      renderLibrary();
      toast('歌曲信息已保存');
    },true);
  }

  async function loadCompletedWork(row) {
    if (row.completedUrl) {
      const response = await fetch(row.completedUrl);
      if (!response.ok) throw Error('读取示例作品失败');
      return response.blob();
    }
    const file = row.example ? previewAudioBlob(row.index,row.duration) :
      await (await import('./recorded-songs.js')).loadVoice(row.id);
    if (!file?.size) throw Error('找不到已保存的歌曲文件');
    return file;
  }

  async function completedRecording(row, anchor, back) {
    const trigger = anchor.getBoundingClientRect();
    const shade = takeElement('div','take-work-menu-shade');
    const menu = takeElement('dialog','song-dropdown take-work-menu');
    menu.setAttribute('aria-label',(row.work?.title || row.title)+'作品操作');
    menu.setAttribute('aria-modal','true');
    const body = takeElement('div','take-work-menu-body');
    const loading = takeElement('p','','正在读取作品…');
    loading.setAttribute('role','status');
    body.append(loading);
    menu.append(body);
    shade.append(menu);
    sheet.parentElement.append(shade);
    sheet.inert = true;
    menu.show();
    positionSongDropdown(trigger,menu);
    shade.onclick = event => {
      if (event.target === shade) menu.close();
    };
    menu.onclose = () => {
      shade.remove();
      if (!appRoot.querySelector('.take-correct-window[open],.take-work-menu[open]')) sheet.inert = false;
      if (sheet.open && anchor.isConnected && !sheet.inert) anchor.focus({preventScroll:true});
    };
    menu.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        menu.close();
      }
      if (event.key === 'Tab') {
        const buttons = [...body.querySelectorAll('button:not(:disabled)')];
        if (!buttons.length || (event.shiftKey ? event.target === buttons[0] : event.target === buttons.at(-1))) {
          event.preventDefault();
          (event.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
        }
      }
    };
    try {
      const file = native ? null : await loadCompletedWork(row);
      if (!menu.open) return;
      loading.remove();
      action(body,'播放',() => {
        menu.close();
        playCompletedWork(row,file);
      });
      action(body,'修改基本信息',() => {
        menu.close();
        editCompletedWork(row,back);
      });
      if (native) {
        action(body,'分享',()=>perform('recordShare',{id:row.id}));
        action(body,'导出',()=>perform('recordExport',{id:row.id,kind:'work'}));
        positionSongDropdown(trigger,menu);
        body.querySelector('button').focus({preventScroll:true});
        return;
      }
      const music = new File([file],row.completedFile,{type:file.type});
      const shareData = {files:[music]};
      if (navigator.share && navigator.canShare?.(shareData)) {
        action(body,'分享',async () => {
          try { await navigator.share(shareData); }
          catch (error) {
            if (error.name !== 'AbortError') toast('分享失败，可导出音乐文件。');
          }
        });
      }
      action(body,'导出',() => download(music.name,music));
      positionSongDropdown(trigger,menu);
      body.querySelector('button').focus({preventScroll:true});
    } catch (error) {
      loading.textContent = error.message || '作品读取失败';
    }
  }
  async function openRecording(row, back = recordingsSheet, onPublished) {
    if (native) {
      if (player.playing) void perform('pause');
    } else {
      fileAudio.pause();
    }
    if (row.example) {
      const key=row.draftId || row.id;
      try {
        row.work=JSON.parse(localStorage.getItem('karaoke-work:'+key)) || row.work;
        if (row.useRealStems && row.work && !row.work.fullSongTimeline) {
          const previous = row.work.trim;
          const trimmed = previous && (previous.start > 0 || previous.end < 8);
          row.work = {...row.work,fullSongTimeline:true,trim:trimmed
            ? {start:qingtianVocalStart+previous.start,end:qingtianVocalStart+previous.end} : null};
        }
        const cover=localStorage.getItem('karaoke-cover:'+key);
        if (cover) {
          row.coverBlob=new Blob([Uint8Array.from(atob(cover),c=>c.charCodeAt(0))],{type:'image/jpeg'});
          row.customCover='photo:preview';
        }
      } catch {}
    }
    let editorPlayer;
    const body = recordingPage('录音详情',() => {
      if (!editorPlayer?.closeVoiceVolume()) back();
    },onPublished ? '返回本曲录音' : '返回我的录音');
    const editor = takeHeading(body,row);
    const playerBox = takeElement('section','', '正在读取试听音频…');
    body.append(playerBox);
    let newCorrection;
    onRecordingChange = (id, changes, result) => {
      if (id === row.id) { Object.assign(row,changes); if (result) newCorrection = result; }
    };
    try {
      const [store, {recordingPlayer}, {recordingTiming}, lyricTools] = await Promise.all([
        import('./recorded-songs.js'), import('./recording-player.js'), import('./recording-timing.js'), import('./recording-lyrics.js')
      ]);
      let voice, savedCorrection;
      if (native) {
        voice = recordingAudio(row,'voice');
        if (row.correctionVersion) savedCorrection = recordingAudio(row,'tuned');
        const source = sourceSong(row);
        const current = player.song?.sourceSongId || player.song?.id;
        if (!source.lyric?.length && !row.sourceLyrics?.length && source.id) {
          if (current===source.id && player.lyric?.length) {
            row.sourceLyrics=player.lyric;
            row.sourceLyricOffset=lyricOffset;
          }
          else void request('tagRead',{id:source.id}).then(data=>{
            row.sourceLyrics=parseSongLyrics(data.lyrics || '');
            editorPlayer?.refreshLyrics();
          }).catch(()=>{});
        }
      } else if (row.useRealStems) {
        const response = await fetch(row.referenceUrl);
        if (!response.ok) throw Error('《晴天》完整人声读取失败');
        voice = await response.blob();
        if (row.example === 'ready') savedCorrection = voice;
      } else if (row.example) {
        const seconds = Math.min(row.duration,8);
        voice = previewAudioBlob(row.index,seconds);
        if (row.example === 'ready') savedCorrection = previewAudioBlob(row.index+1,seconds);
      } else {
        [voice,savedCorrection] = await Promise.all([store.loadVoice(row.id),store.loadCorrection(row.id)]);
      }
      if (!playerBox.isConnected || !sheet.open) return;
      if (!voice) { playerBox.textContent = '未找到这次录制的人声文件'; return; }
      const stems = row.example && !row.useRealStems ? {} : sourceSong(row).accompaniment || {};
      const backingUrl = native ? (row.backingAvailable ? recordingAudio(row,'backing') : '') :
        row.backingUrl?.startsWith('blob:') ? stems.url : row.backingUrl || stems.url;
      const reference = native ? (row.referenceAvailable ? recordingAudio(row,'reference') : '') :
        row.referenceUrl?.startsWith('blob:') ? stems.vocalsUrl : row.referenceUrl || stems.vocalsUrl;
      const duration = row.example && !row.useRealStems ? Math.min(8,row.duration) : row.duration;
      const demoStems = row.example && row.example !== 'unavailable' && !row.useRealStems;
      const correctionDialog = takeElement('dialog','take-correct-window');
      correctionDialog.setAttribute('aria-label',native ? '自动修音' : 'AI 人声修音');
      const shade = takeElement('div','take-correct-shade');
      shade.append(correctionDialog);
      shade.onclick = event => { if (event.target === shade) correctionDialog.close(); };
      let opener;
      correctionDialog.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); correctionDialog.close(); }
        if (event.key === 'Tab') {
          const buttons = [...correctionDialog.querySelectorAll('button')].filter(b => !b.hidden && !b.disabled);
          const next = buttons[(buttons.indexOf(document.activeElement) + buttons.length + (event.shiftKey ? -1 : 1)) % buttons.length];
          event.preventDefault();
          next?.focus();
        }
        event.stopPropagation();
      };
      function closeCorrection() {
        shade.remove();
        sheet.inert = false;
        if (sheet.open && opener?.isConnected) {
          const target = opener.hidden ? details.querySelector('.take-export-version input:checked') : opener;
          target?.focus({preventScroll:true});
        }
      }
      correctionDialog.onclose = closeCorrection;
      function showCorrection() {
        opener = document.activeElement;
        sheet.parentElement.append(shade);
        sheet.inert = true;
        correctionDialog.setAttribute('aria-modal','true');
        correctionDialog.show();
        (run.hidden ? closeButton : run).focus();
      }
      let closeClipEditor;
      editorPlayer = recordingPlayer(playerBox, voice, duration, {
        trim:row.work?.trim, initialPosition:row.useRealStems ? qingtianVocalStart : 0,
        populateLyricRow, paintLyricProgress,
        getLyrics:() => {
          const {duration:songDuration,lines:originalLines,shift} = recordingSourceLyrics(row);
          const plain = row.work?.lyrics?.trim() || '';
          const draft = row.work?.lyricEdits;
          const timed = draft?.length
            ? lyricTools.previewLyricCues({lines:originalLines,shift},recordingTiming(row),draft)
            : parseSongLyrics(plain).filter(line => line.text);
          const source = timed.length ? timed : originalLines;
          const lines = source.filter(line => line.text && Number.isFinite(Number(line.time)))
            .map(line => ({...line,time:Number(line.time),
              translation:playbackPrefs['显示歌词翻译']===false ? '' : line.translation})).sort((a,b)=>a.time-b.time);
          return {lines,plain,shift:timed.length ? 0 : shift,recordingTime:timed.length>0,songDuration};
        },
        openClipEditor:(page,trigger,animateReturn) => {
          const close = $('#toolClose'), title = $('#toolTitle');
          const previousBack = close.onclick, previousLabel = close.getAttribute('aria-label');
          body.append(page);
          sheet.dataset.title = title.textContent = '剪辑录音';
          sheet.scrollTop = 0;
          close.setAttribute('aria-label','返回录音详情');
          close.focus({preventScroll:true});
          function returnToDetails() {
            closeClipEditor = null;
            page.remove();
            sheet.dataset.title = title.textContent = '录音详情';
            close.setAttribute('aria-label',previousLabel);
            close.onclick = previousBack;
            sheet.removeEventListener('cancel',cancel);
            trigger.focus({preventScroll:true});
          }
          function cancel(event) {
            event.preventDefault();
            animateReturn(returnToDetails);
          }
          close.onclick = () => animateReturn(returnToDetails);
          sheet.addEventListener('cancel',cancel);
          closeClipEditor = returnToDetails;
        },
        openCorrection:showCorrection,
        clock:time, icon:uiIcon, beforePlay:() => native ? perform('pause') : fileAudio.pause(), notify:toast,
        reference:demoStems ? previewAudioBlob(row.index+1,duration) : row.useRealStems ? voice : reference,
        backing:demoStems ? previewAudioBlob(row.index-12,duration) : backingUrl,
        offset:row.offset, rate:row.rate, delay:row.delay
      });
      releaseRecordingAudio = () => {
        if (correctionDialog.open) { correctionDialog.close(); closeCorrection(); }
        closeClipEditor?.();
        editorPlayer.dispose();
      };
      let corrected = newCorrection || savedCorrection;
      row.hasCorrection = !!corrected;
      editorPlayer.setCorrection(corrected);

      const panel = takeElement('section','take-correction');
      const statusHead = takeElement('div','take-status-head');
      const title = takeElement('h3','',native ? '自动修音' : 'AI 人声修音');
      title.insertAdjacentHTML('afterbegin','<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M2 10v4m5-9v14m5-17v20m5-15v10m5-7v4"/></svg>');
      statusHead.append(title,takeBadge(row));
      const message = takeElement('p','take-description');
      const correctionNotice = takeElement('p','take-description',
        '修音效果可能不理想，尤其是演唱与原唱节拍没对齐时。修音可能需要较长时间。');
      const progressArea = takeElement('div','take-correct-progress');
      const progressLabel = takeElement('span','');
      const progressValue = takeElement('span','take-correct-percent');
      const progressBar = document.createElement('progress');
      progressBar.max = 100;
      progressBar.setAttribute('aria-label',row.example ? '演示修音进度' : '修音进度');
      const progressHeader = takeElement('div','take-correct-progress-label');
      progressHeader.append(progressLabel,progressValue);
      progressArea.append(progressHeader,progressBar);
      panel.setAttribute('aria-live','polite');
      progressArea.setAttribute('aria-live','off');
      const run = button('开始修音', () => runTakeCorrection(row,voice,store));
      run.className = 'take-run';
      const cancel = button('取消修音',() => cancelTakeCorrection(row.id));
      cancel.className = 'take-correct-cancel';
      panel.append(statusHead,message,correctionNotice,progressArea,run,cancel);

      const closeButton = button('×',()=>correctionDialog.close());
      closeButton.setAttribute('aria-label','关闭');
      closeButton.className = 'take-correct-close';
      correctionDialog.append(closeButton,panel);

      const sound = takeElement('section','take-sound-page');
      sound.append(playerBox);
      const details = recordingEditors(body,sound,editorPlayer.pause,editorPlayer.refreshLyrics);
      const more = takeElement('div','take-extra-actions');
      function getTrack(useTuned,denoise) {
        if (useTuned) return {key:'tuned',audio:corrected};
        if (native && row.mixed && !denoise) return {key:'mix'};
        return {key:'voice',audio:voice};
      }
      const refreshVersion = renderWorkFields(details,row,{getTrack,showCorrection},editor,more,backingUrl,
        editorPlayer,playerBox,recordingTiming(row),lyricTools,onPublished);
      const exportVoice = action(more,'导出清唱',() => {
        if (native) return perform('recordExport',{id:row.id,kind:'voice'});
        const ext = voice.type.includes('wav') ? '.wav' : voice.type.includes('mp4') ? '.m4a' : voice.type.includes('ogg') ? '.ogg' : '.webm';
        download(row.title + ' - 清唱' + ext, voice);
      });
      const exportBacking = action(more,'导出伴奏',async () => {
        if (native) return perform('recordExport',{id:row.id,kind:'backing'});
        exportBacking.disabled = true;
        try {
          let audio;
          if (demoStems) audio = previewAudioBlob(row.index-12,duration);
          else {
            const response = await fetch(backingUrl);
            if (!response.ok) throw Error('伴奏读取失败');
            audio = await response.blob();
          }
          const extension = audio.type.includes('mpeg') ? 'mp3' : audio.type.includes('mp4') ? 'm4a' :
            audio.type.includes('flac') ? 'flac' : audio.type.includes('ogg') ? 'ogg' :
            audio.type.includes('webm') ? 'webm' : audio.type.includes('wav') ? 'wav' : '';
          download(row.title+'-伴奏'+(extension ? '.'+extension : ''),audio);
        } catch (error) { toast(error.message || '伴奏导出失败'); }
        finally { exportBacking.disabled = !backingUrl && !demoStems; }
      });
      exportBacking.disabled = !backingUrl && !demoStems;
      const exportTuned = action(more,'导出修音清唱', () => native
        ? perform('recordExport',{id:row.id,kind:'tuned'})
        : download(row.title + ' - 修音清唱.wav',corrected));
      const exportEdited = action(more,'导出修改后的清唱',async () => {
        const {kind,...vocalEdit} = editorPlayer.getVocalEdit();
        const source = kind === 'tuned' ? corrected : voice;
        exportEdited.disabled = true;
        try {
          if (native) {
            await perform('recordExport',{id:row.id,kind,vocalEdit});
          } else {
            const {renderWave} = await import('./work-export.js');
            const wav = await renderWave(source,'',row,new Uint8Array(),vocalEdit.trim,vocalEdit.denoise,vocalEdit.gain);
            download(row.title+' - 修改后的清唱.wav',wav);
          }
        } catch (error) {
          toast(error.message || '清唱导出失败');
        } finally {
          exportEdited.disabled = false;
        }
      });
      exportEdited.classList.add('take-export-edited');
      more.prepend(exportBacking,exportVoice,exportTuned,exportEdited);
      const remove = action(more,'删除录音', () => {
        const confirm = settingsPage('删除录音', () => openRecording(row,back),'返回作品');
        info(confirm, '删除这次录制的《'+row.title+'》？');
        action(confirm,'确认删除',async () => {
          try {
            await deleteRecording(row);
            back();
          } catch { toast('删除录音失败'); }
        });
      });
      remove.classList.add('take-delete');
      let completedHere = false;
      function refreshProgress() {
        const state = takeState(row);
        const running = state === 'running';
        const complete = state === 'ready' && completedHere;
        progressArea.hidden = !running && !complete;
        const job = correctionJobs.get(row.id);
        cancel.hidden = !running || !!job?.saving;
        cancel.disabled = !!job?.cancelling;
        cancel.textContent = cancel.disabled ? '正在取消…' : '取消修音';
        const progress = job?.progress;
        const percent = complete ? 100 : progress?.percent ?? (row.example ? 0 : null);
        editorPlayer.setCorrecting(running,percent);
        if (progressArea.hidden) return;
        if (percent === null) progressBar.removeAttribute('value');
        else progressBar.value = percent;
        progressValue.textContent = percent === null ? '' : percent+'%';
        progressLabel.textContent = row.example ? '演示进度' :
          complete ? '已保存' : !progress ? '准备修音…' :
            progress.processed === progress.total ? '正在保存…' :
              '已处理 '+time(progress.processed)+' / '+time(progress.total);
      }
      function refresh() {
        const state = takeState(row);
        const startFocused = document.activeElement === run;
        const missingModel = native && canCorrect(row) && !row.pitcherInstalled && state !== 'running';
        panel.dataset.state = state;
        const running = state === 'running';
        if (running) closeButton.replaceChildren(takeElement('span','','最小化'));
        else closeButton.textContent = '×';
        closeButton.setAttribute('aria-label',running ? '最小化' : '关闭');
        closeButton.classList.toggle('is-minimize',running);
        statusHead.lastChild.replaceWith(takeBadge(row));
        const descriptions = {
          available:missingModel ? '' : '跟随原唱校准音高，保留原声供对比。',
          ready:row.example ? '示例试听已就绪，真实录音可使用修音模型。' : '修音已完成，可以切换原声和修音版试听。',
          running:native ? '正在手机上修音，可返回列表。请保持应用运行。' :
            row.example ? '正在为示例生成修音版…' : '本机正在处理，可返回列表。请保持网页和开发服务运行。',
          failed:row.correctionError || '上次修音未完成，可以重试。',
          unavailable:'录制时缺少参考人声。'
        };
        const description = descriptions[state] ?? '';
        const installHint = '请到「设置 → 其他 → 关于 → 从文件夹安装修音模型」，安装 Diff-Pitcher 后重新打开录音详情。';
        message.textContent = missingModel ? [description,installHint].filter(Boolean).join(' ') : description;
        message.hidden = !message.textContent;
        run.hidden = missingModel || !canCorrect(row) || !['available','failed','ready'].includes(state);
        correctionNotice.hidden = run.hidden;
        if (state === 'running' && correctionDialog.open && startFocused) closeButton.focus();
        run.textContent = native ? (state === 'failed' ? '重试 Diff-Pitcher 修音' : 'Diff-Pitcher 模型修音') :
          state === 'failed' ? '重试修音' : state === 'ready' ? '重新修音' : '一键修音';
        refreshVersion();
        exportTuned.hidden = !corrected;
        more.classList.toggle('two-columns',Boolean(corrected));
        remove.disabled = state === 'running';
        refreshProgress();
      }
      refresh();
      if (native) addNativeMixTools(more,row);
      onRecordingChange = (id, changes, result) => {
        if (id !== row.id) return;
        Object.assign(row,changes);
        if (result) {
          completedHere = true;
          corrected = result;
          editorPlayer.setCorrection(result);
        }
        refresh();
      };
      onCorrectionProgress = id => { if (id === row.id) refreshProgress(); };
    } catch { if (playerBox.isConnected && sheet.open) playerBox.textContent = '录音读取失败，请返回后重试。'; }
  }
  function addNativeMixTools(more, row) {
    if (row.noteScore) more.append(takeElement('p','take-note-score','跟唱得分 ' + row.noteScore.score + ' / 10000'));
    if (!row.backingAvailable && !row.mixed) return;
    const b = document.createElement('details');
    b.className = 'take-work-form';
    b.append(takeElement('summary','','混音设置'));
    more.append(b);
    const play = action(b,'播放混音',async () => {
      if (await perform('recordPlay',{id:row.id,kind:'mix'}) !== null) { sheet.close(); navigate('music'); }
    });
    const exportMix = action(b,'导出混音',() => perform('recordExport',{id:row.id,kind:'mix'}));
    play.hidden = exportMix.hidden = !row.mixed;
    if (row.backingAvailable) {
      const saved = row.mixSettings;
      const gainPercent = (gain, fallback) => Number.isFinite(gain) ? Number((gain * 100).toFixed(8)) : fallback;
      const legacy = row.mixed && !saved ? info(b,'旧混音未记录参数。生成新混音后会保留设置。') : null;
      const voice = input(b,'人声音量（0–200%）',gainPercent(saved?.voiceGain,100),'number');
      const music = input(b,'伴奏音量（0–200%）',gainPercent(saved?.musicGain,70),'number');
      const offset = input(b,'人声延迟校正（毫秒）',saved?.offsetMs ?? 0,'number');
      const generate = action(b,'生成混音',async () => {
        const voicePercent = voice.valueAsNumber;
        const musicPercent = music.valueAsNumber;
        const offsetMs = offset.valueAsNumber;
        if (![voicePercent,musicPercent].every(value => value >= 0 && value <= 200) ||
            !Number.isInteger(offsetMs) || Math.abs(offsetMs) > 1000)
          return toast('请检查音量和延迟范围');
        const settings = {voiceGain:voicePercent/100,musicGain:musicPercent/100,offsetMs};
        const controls = [voice,music,offset,generate];
        for (const control of controls) control.disabled = true;
        b.setAttribute('aria-busy','true');
        try {
          if (await perform('recordMix',{id:row.id,...settings}) !== null) {
            row.mixed = true;
            row.mixSettings = settings;
            play.hidden = exportMix.hidden = false;
            legacy?.remove();
          }
        } finally {
          for (const control of controls) control.disabled = false;
          b.removeAttribute('aria-busy');
        }
      });
    }
  }
  function openTool(title){
    clearRecordingAudio();
    const changing = sheet.open && sheet.dataset.title !== title;
    sheet.removeAttribute('aria-busy');
    sheet.classList.toggle('playback-settings-glass', title === '播放设置' ||
      (sheet.open && sheet.classList.contains('playback-settings-glass')));
    sheet.dataset.title = title;
    sheet.querySelector('.nav-manage')?.remove();
    sheet.classList.remove('nav-library','settings-page', 'import-page', 'recording-page', 'playlist-picker', 'song-dropdown');
    const heading = $('#toolTitle'), close = $('#toolClose'), body = $('#toolBody');
    delete heading.dataset.userText;
    heading.textContent = title;
    setUiIcon(close, 'close');
    close.setAttribute('aria-label', '关闭');
    close.onclick = () => sheet.close();
    body.replaceChildren();
    openPhoneDialog(sheet);
    if (changing) enterScreen(body, 14);
    return body;
  }
  function input(body,label,value='',type='text'){const l=document.createElement('label');l.className='tool-field';l.textContent=label;const el=document.createElement('input');el.type=type;el.value=value;l.append(el);body.append(l);return el}
  function action(body,text,fn){const b=button(text,fn);b.className='tool-action';body.append(b);return b}
  function info(body,text){const p=document.createElement('p');p.textContent=text;body.append(p);return p}
  function libraryConfig(body){
    info(body,'选择显示的分类，用上移／下移调整顺序；至少保留一个分类。');
    const redraw=()=>{body.querySelectorAll('.library-config-row').forEach(row=>row.remove());const tabs=[...appRoot.querySelectorAll('[data-category]')];tabs.forEach((tab,index)=>{const row=document.createElement('div');row.className='tool-row library-config-row';const box=input(row,tab.textContent,'','checkbox');box.checked=!tab.hidden;box.onchange=()=>{if(!box.checked&&tabs.filter(t=>!t.hidden).length===1){box.checked=true;return toast('至少保留一个分类')}tab.hidden=!box.checked;if(tab.hidden&&libraryCategory===tab.dataset.category){libraryCategory=tabs.find(t=>!t.hidden).dataset.category;filter=null;renderLibrary()}save()};if(index>0)row.append(button('上移',()=>{tab.parentElement.insertBefore(tab,tabs[index-1]);save();redraw()}));if(index<tabs.length-1)row.append(button('下移',()=>{tab.parentElement.insertBefore(tabs[index+1],tab);save();redraw()}));body.append(row)})};redraw();
  }
  function category(){return libraryCategory;}
  function displaySongTitle(song){
    const filename=String(song.path||'').split(/[\\/]/).pop().split(/[?#]/)[0];
    const extension=filename.match(/\.(mp3|flac|wav|m4a|aac|ogg|opus|wma|ape|aiff|aif|alac|amr|mp4)$/i)?.[0]||'';
    const title=String(song.title||filename||'未知歌曲');
    const clean=extension&&title.toLowerCase().endsWith(extension.toLowerCase())?title.slice(0,-extension.length):title;
    return clean;
  }
  function songSubtitle(song,showAccompaniment=!listenOnly){
    const unknown=/^(?:<unknown>|unknown|未知(?:歌手|专辑)?|本地导入)$/i;
    const artist=String(song.artist||'').trim(),album=String(song.album||'').trim();
    const parts=[artist&&!unknown.test(artist)?artist:'未知歌手'];
    if(song.downloadKey)parts.unshift(song.bitRate?song.bitRate+' kbps':'原始音质');
    if(playbackPrefs['显示专辑名']!==false&&album&&!unknown.test(album))parts.push(album);
    const duration=Number(song.duration);
    if(playbackPrefs['显示歌曲时长']!==false&&Number.isFinite(duration)&&duration>0){
      parts.push(time(duration));
    }
    // 仅以手机校验过的实际成品判断伴奏状态。
    if(showAccompaniment){const currentTask=separationState?.task;const queuedTask=separationState?.queue?.find(item=>String(item.songId)===String(song.id));const live=String(currentTask?.songId)===String(song.id)?currentTask:queuedTask?{status:'queued',...queuedTask}:song.accompaniment;const state=live?.status||'missing';if(state==='lyrics')parts.unshift('正在识别歌词');else if(!['ready','complete','lyricsFailed'].includes(state))parts.unshift(state==='queued'&&live?.position?'等待生成 · 第'+live.position+'首':['ready','complete'].includes(state)?'伴奏已就绪':state==='paused'?'生成已暂停':state==='failed'?'生成失败':['queued','downloading','installing','decoding','generating','verifying'].includes(state)?'正在生成伴奏 · '+Math.floor(Number(live?.progress||0)*100)+'%':'未生成伴奏')}
    return parts.join(' · ');
  }
  function isInLibrary(song){
    return song.id != null && !deletedSongs.has(song.id) && !webSettings.hiddenIds.includes(song.id)
      && !webSettings.blacklist.some(path => song.folder === path || song.path === path || song.path?.startsWith(path.replace(/\/$/,'') + '/'));
  }
  function isNavidromeSong(song){return !!(song?.navidrome||song?.navidromeDemo);}
  function compareLibrarySongs(a,b){
    const order=sortKey==='duration'?(a.duration||0)-(b.duration||0)
      :String(a[sortKey]||'').localeCompare(String(b[sortKey]||''),'zh-CN');
    return sortDirection*order;
  }
  function compareAccompaniment(a,b){
    return Number(hasPlayableAccompaniment(b))-Number(hasPlayableAccompaniment(a));
  }
  function visibleTracks(){
    const query=$('#songSearch').value.trim().toLocaleLowerCase();
    let songs=tracks.filter(song=>isInLibrary(song)&&
      [song.title,song.artist,song.album,song.path].join(' ').toLocaleLowerCase().includes(query));
    if(libraryScope==='history')songs=songs.filter(t=>browserHistories.some(h=>h.id===t.id)).sort((a,b)=>(browserHistories.find(h=>h.id===b.id)?.at||0)-(browserHistories.find(h=>h.id===a.id)?.at||0));
    else if(libraryScope==='recent')songs.sort((a,b)=>(b.modified||0)-(a.modified||0));
    else songs.sort(compareLibrarySongs);
    if(filter){if(filter.type==='playlist'){const list=listRows.find(l=>l.id===filter.id);songs=songs.filter(t=>(list?.songs||[]).includes(t.id));const order=playlistSort[filter.id];if(order)songs.sort((a,b)=>order.direction*(order.key==='duration'?(a.duration||0)-(b.duration||0):String(a[order.key]||'').localeCompare(String(b[order.key]||''),'zh-CN')));else songs.sort((a,b)=>(list?.songs||[]).indexOf(a.id)-(list?.songs||[]).indexOf(b.id));}else songs=songs.filter(t=>t[filter.type]===filter.id)}
    if(!listenOnly){
      songs.sort(compareAccompaniment);
    }
    if(category()==='ready')songs=songs.filter(song=>song.accompaniment?.status==='ready');
    return songs;
  }
  const preparationFlights=new Set();
  let lastLibraryView;
  renderLibrary = function(){
    renderOnlineSongs();
    drawLibrary();
    const view = {category: libraryCategory, scope: libraryScope, detail: filter?.id};
    const previous = lastLibraryView;
    lastLibraryView = view;
    if (!previous || $('#libraryPage').hidden) return;
    if (previous.category === view.category && previous.scope === view.scope && previous.detail === view.detail) return;
    const tabs = Array.from(appRoot.querySelectorAll('[data-category]'), tab => tab.dataset.category);
    const back = previous.category === view.category
      ? previous.detail != null && view.detail == null
      : tabs.indexOf(view.category) < tabs.indexOf(previous.category);
    const list = !$('#collectionList').hidden ? $('#collectionList')
      : $('#libraryEmpty').hidden ? $('#libraryList') : $('#libraryEmpty');
    enterScreen(list, back ? -16 : 16);
  };
  function librarySongHead(song,onPlay,remote=false,cloud=false,art=takeElement('span','mini-cover')){
    const head=button('',onPlay);
    head.className='library-song-head';
    const verb=remote||listenOnly?'播放':hasPlayableAccompaniment(song)?'开始K歌':'演唱素材准备';
    head.setAttribute('aria-label',verb+' '+(cloud?'云端歌曲 ':'')+song.title);
    const artworkKey=JSON.stringify([song.sleeve || '',song.cover || '',song.modified || 0]);
    if(art.dataset.libraryArtwork!==artworkKey){
      art.dataset.libraryArtwork=artworkKey;
      cover(art,song);
    }
    const text=takeElement('div','library-info');
    const subtitle=takeElement('p','',songSubtitle(song,!remote&&!listenOnly));
    if(cloud){
      const label=cloudSongBadge(song.navidromeId||song.id);
      subtitle.classList.add('cloud-song-meta');
      subtitle.replaceChildren(takeElement('span','cloud-song-info',subtitle.textContent),
        label?' · ':'',takeElement('span','cloud-song-source',label));
    }
    subtitle.title=subtitle.textContent;
    text.append(takeElement('h3','',displaySongTitle(song)),subtitle);
    head.append(art,text);
    return head;
  }
  function libraryCollectionTile({title,art,count,artist,remote=false},onOpen){
    const tile=button('',onOpen);
    tile.className='collection-tile';
    if(remote)tile.dataset.userText='';
    const artwork=takeElement('span','collection-art');
    cover(artwork,art);
    const caption=takeElement('span','collection-caption');
    const meta=takeElement('small',artist?'album-caption-meta':'',count);
    if(artist){
      const name=takeElement('span','',artist);
      name.title=artist;
      meta.replaceChildren(name);
      if(count)meta.append(takeElement('span','',count));
    }
    tile.setAttribute('aria-label',['打开 '+title,artist,artist?count:''].filter(Boolean).join('，'));
    caption.append(takeElement('strong','',title),meta);
    tile.append(artwork,caption);
    return tile;
  }
  function applyCollectionLayout(list,controls,layout){
    list.classList.add('collection-list');
    list.classList.toggle('grid',layout==='grid');
    list.classList.toggle('list',layout==='list');
    for(const [mode,control] of Object.entries(controls)){
      control.setAttribute('aria-pressed',String(mode===layout));
    }
  }
  let singableIds=[];
  function drawLibrary(){
    appRoot.querySelectorAll('[data-category]').forEach(tab=>tab.setAttribute('aria-selected',String(tab.dataset.category===libraryCategory)));
    const collection=['album','artist','genre','folder','playlist'].includes(category())&&!filter;
    const quickPlaylist=category()==='songs' && filter?.type==='playlist';
    const songsTab=$('[data-category="songs"]');
    songsTab.toggleAttribute('data-user-text',quickPlaylist);
    const tabName=quickPlaylist?(listRows.find(list=>list.id===filter.id)?.name||filter.name):'歌曲';
    if(songsTab.textContent!==tabName)songsTab.textContent=tabName;
    $('#collectionToolbar').hidden=quickPlaylist||(!collection&&!filter);$('#collectionBack').hidden=!filter;$('.view-switch').hidden=!collection;
    $('#collectionList').hidden=!collection;$('#libraryList').hidden=collection;$('.library-heading').hidden=collection;
    $('#newPlaylist').hidden=category()!=='playlist'||!!filter;$('#batchToolbar').hidden=!editMode||collection;
    const songList=$('#libraryList');
    // 伴奏进度和曲库事件会重画行，保留相同来源的图片及其解码结果。
    const artwork=new Map([...songList.querySelectorAll('.library-song')].map(row=>
      [row.dataset.songId,row.querySelector('.library-song-head .mini-cover')]));
    songList.replaceChildren();$('#collectionList').replaceChildren();$('#libraryEmpty').hidden=true;
    if(collection){singableIds=[];renderGroups();return}
    const songs=visibleTracks();visibleIds=songs.map(s=>s.id);visibleSongNames=visibleIds;
    syncPlaybackMode();$('#collectionHeading').textContent=filter?.name||filter?.id||'';if(filter?.type==='playlist'){$('#collectionHeading').append(button('添加歌曲',()=>addPlaylistSongs(filter.id)),button('管理',()=>playlistActions(filter.id)))}
    const cloud=new Set(cloudSongs);
    const displayed=cloud.size?[...songs,...cloudSongs].sort((a,b)=>
      (listenOnly?0:compareAccompaniment(a,b))||compareLibrarySongs(a,b)):songs;
    singableIds=displayed.filter(hasPlayableAccompaniment).map(song=>song.id);
    const cloudQueue=cloud.size?displayed.filter(song=>cloud.has(song)):[];
    $('#libraryEmpty').hidden=!!displayed.length||!$('#cloudSongStatus').hidden;
    $('#libraryEmpty h2').textContent=$('#songSearch').value.trim()?'没有找到歌曲':libraryScope==='history'?'还没有播放记录':'暂无歌曲';
    $('#libraryEmpty p').textContent=$('#songSearch').value.trim()?'试试其他歌名或歌手。':'打开左上角菜单，选择“导入音乐”。';
    displayed.forEach(song=>{
      const online=cloud.has(song);
      const row=document.createElement('article');row.className='library-song';row.dataset.songId=String(song.id);
      if(editMode){
        const target=takeElement('label','song-check-target');
        const check=takeElement('input','song-check');
        check.type='checkbox';
        check.checked=checkedSongs.has(song.id);
        check.setAttribute('aria-label','选择 '+song.title);
        check.onchange=()=>{
          if(check.checked)checkedSongs.add(song.id);
          else checkedSongs.delete(song.id);
          updateBatchToolbar();
        };
        target.append(check);
        row.append(target);
      }
      if(online){
        row.dataset.cloudSong='';
        row.dataset.navidromeId=song.navidromeId||song.id;
        row.dataset.userText='';
      }
      row.append(librarySongHead(song,()=>online&&listenOnly?playCloudSong(song,cloudQueue):play(song.id,false),
        false,online,artwork.get(row.dataset.songId) ?? undefined));
      row.append(songMoreButton('歌曲操作 '+song.title,event => songActions(song,event.currentTarget)));
      songList.append(row);
    });
    syncCurrentSong();updateBatchToolbar();
  }
  function renderGroups(){
    const query=$('#songSearch').value.toLowerCase();let entries;const available=tracks.filter(t=>!deletedSongs.has(t.id)&&!webSettings.hiddenIds.includes(t.id)&&!webSettings.blacklist.some(path=>t.folder===path||t.path===path||t.path?.startsWith(path.replace(/\/$/,'')+'/')));
    if(category()==='playlist')entries=listRows.map(l=>({id:l.id,title:l.name,songs:available.filter(t=>l.songs.includes(t.id))}));
    else {const groups=new Map();available.forEach(t=>{const key=t[category()]||'未知';if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t)});entries=Array.from(groups,([id,songs])=>({id,title:category()==='folder'?id.split(/[\\/]/).pop():id,songs}));}
    if (category()==='playlist') entries.unshift({title:'已完成作品',songs:[],completedWorks:true});
    entries=entries.filter(e=>e.title.toLowerCase().includes(query));$('#collectionHeading').textContent=entries.length+' 项';applyCollectionLayout($('#collectionList'),{grid:$('#gridView'),list:$('#listView')},collectionView);
    entries.forEach(e=>{
      const isAlbum=category()==='album';
      const albumTitle=isAlbum&&e.id==='本地导入'?'未知专辑':e.title;
      const artists=isAlbum?new Set(e.songs.map(song=>String(song.artist||'').trim())
        .filter(name=>name&&!/^(?:<unknown>|unknown|未知歌手)$/i.test(name))):null;
      const artist=artists&&(artists.size>1?'群星':artists.values().next().value||'未知歌手');
      const art=category()==='artist'&&e.songs[0]?.artistCover?{cover:e.songs[0].artistCover}:e.songs[0];
      const tile=libraryCollectionTile({title:albumTitle,art,count:e.songs.length+' 首',artist},
        ()=>e.completedWorks?recordingsSheet({playlist:true}):openSource(e));
      $('#collectionList').append(tile);
      if (e.completedWorks) {
        const small=tile.querySelector('small');
        const previewCount = previewRecordingRows().filter(row => row.completedFile).length;
        small.textContent = previewCount+' 首';
        storedRecordings().then(rows=>{
          if (tile.isConnected) small.textContent = (previewCount+rows.filter(row=>row.completedFile).length)+' 首';
        }).catch(()=>{});
      }
    });
    if(category()==='playlist'&&filter)playlistActions(filter.id);
  }
  getSongMeta = name=>{const s=tracks.find(t=>t.id===name||t.title===name)||player.song||{};return {artist:s.artist||'未知歌手',album:s.album||'未知专辑',genre:s.genre||'未知流派'}};
  syncMusicPlayer = ()=>{}; syncMiniPlayer = ()=>{}; // 服务状态是唯一事实来源，不再让演示计时器覆盖它。
  function hasPlayableAccompaniment(song){
    const accompaniment=song?.accompaniment;
    return accompaniment?.status==='ready'&&(native||!!accompaniment.url||song.navidromeDemo);
  }
  function accompanimentOrder(id){
    return singableIds.includes(id)?singableIds:[id];
  }
  async function startKaraoke(id,order=accompanimentOrder(id)){
    if(await perform('separationPlay',{id,queue:order})===null)return false;
    const song=findPlayerTrack(id);
    if(!native&&song)void prepareKaraokeLyrics(song);
    if(listenOnly){setKaraokeMode(true);save()}
    navigate('home');
    return true;
  }
  async function play(id,open=true,preparationSource){
    if(!listenOnly){
      const song=findPlayerTrack(id)||(player.song?.id===id?player.song:null);
      if(!hasPlayableAccompaniment(song))return requestPreparation(song,preparationSource);
      await startKaraoke(id);
      return;
    }
    const result=await perform('play',{id,queue:visibleIds.length?visibleIds:tracks.map(song=>song.id)});
    if(result!==null&&open)navigate(listenOnly?'music':'home');
  }
  function queueSourceId(song){
    return String(song.sourceSongId??song.id);
  }
  async function openPlaybackQueue(karaoke=false){
    let songs=await perform('queue');
    if(!Array.isArray(songs))return;
    const body=openTool(karaoke?'演唱队列':'播放队列');
    const list=document.createElement('div');
    list.className='queue-tracks';
    body.append(list);
    function canSing(song){
      const source=findPlayerTrack(queueSourceId(song));
      return !song.recordingId&&hasPlayableAccompaniment(source??song);
    }
    function iconButton(label,icon,fn){
      const b=button('',fn);
      b.setAttribute('aria-label',label);
      setUiIcon(b,icon);
      return b;
    }
    function render(){
      list.replaceChildren();
      for(const song of songs){
        const row=document.createElement('div');
        row.className='queue-track';
        const id=karaoke?queueSourceId(song):song.id;
        row.dataset.songId=id;
        const title=button(song.title,async()=>{
          if(!karaoke){
            if(await perform('play',{id,queue:songs.map(t=>t.id)})!==null)sheet.close();
            return;
          }
          if(!canSing(song)){render();return;}
          const order=[...new Set(songs.filter(canSing).map(queueSourceId))];
          list.inert=true;
          try{
            if(await startKaraoke(id,order)&&sheet.contains(list)&&sheet.open){
              sheet._returnFocus=$('#singTitle');
              sheet.close();
            }
          }finally{list.inert=false}
        });
        title.className='queue-song';
        title.dataset.userText='';
        const artist=document.createElement('span');
        artist.textContent=song.artist?' - '+song.artist:'';
        title.append(artist);
        if(karaoke){
          const ready=canSing(song);
          const status=document.createElement('small');
          status.textContent=ready?'伴奏已就绪':song.recordingId?'录音作品':'暂无可用伴奏';
          title.append(status);
          title.disabled=!ready;
        }
        const favorite=iconButton('收藏 '+song.title,'heart',async()=>{
          favorite.disabled=true;
          try{await perform('favorite',{id});paintQueueState()}finally{favorite.disabled=false}
        });
        favorite.className='queue-heart';
        favorite.disabled=isNavidromeSong(song);
        row.append(title,favorite);
        row.append(iconButton('移出队列 '+song.title,'close',async()=>{
          if(await perform('queueRemove',{id:song.id})===null)return;
          songs=songs.filter(t=>t.id!==song.id);
          render();
        }));
        list.append(row);
      }
      if(!list.childElementCount)info(list,karaoke?'演唱队列为空':'队列为空');
      paintQueueState();
    }
    render();
    list.querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'});
  }
  function paintQueueState(){
    const karaoke=sheet.dataset.title==='演唱队列';
    if(!sheet.open||(!karaoke&&sheet.dataset.title!=='播放队列'))return;
    const favorites=listRows.find(p=>p.id==='1')?.songs||[];
    const currentId=karaoke&&player.song?queueSourceId(player.song):String(activeId);
    for(const row of sheet.querySelectorAll('.queue-track')){
      const current=row.dataset.songId===currentId;
      row.setAttribute('aria-current',String(current));
      const heart=row.querySelector('.queue-heart');
      const loved=current&&(!karaoke||!isKaraokePlayback())?player.favorite:favorites.includes(row.dataset.songId);
      if(heart.getAttribute('aria-pressed')!==String(!!loved)){
        heart.setAttribute('aria-pressed',String(!!loved));
        setUiIcon(heart,loved?'heart-filled':'heart');
      }
    }
  }
  function installControls(){
    $('#songSearch').oninput=()=>renderLibrary();
    $('#karaokeModeToggle').onclick=async event=>{
      const toggle=event.currentTarget;
      const enable=listenOnly;
      toggle.disabled=true;
      try {
        if(!native)await browserLibraryReady;
        if(await perform('stopPlayback')===null)return;
        setKaraokeMode(enable);
        save();
      } finally {
        toggle.disabled=false;
      }
    };
    $('#miniOpen').onclick=event=>{
      if(!activeId)return navigate('library');
      if(listenOnly||player.song?.recordingId)return navigate('music');
      if(isKaraokePlayback())return navigate('home');
      return openMiniKaraoke(event.currentTarget);
    };
    $('#miniPlay').onclick=event=>activeId&&(listenOnly||player.song?.recordingId||isKaraokePlayback())?perform('toggle'):openMiniKaraoke(event.currentTarget);
    $('#musicPlay').onclick=()=>perform('toggle');
    $('#singPlay').onclick=event=>{
      if(!activeId)return navigate('library');
      if(!listenOnly&&!player.song?.sourceSongId&&!player.song?.recordingId){
        play(player.song?.id,true,event.currentTarget);
        return;
      }
      perform('toggle');
    };
    ['#musicNext','#nextSong','#miniNext'].forEach(id=>$(id).onclick=()=>perform('next'));
    ['#musicPrevious','#previousSong'].forEach(id=>$(id).onclick=()=>perform('previous'));
    ['#seek','#musicSeek'].forEach(id=>$(id).oninput=event=>{
      const input=event.currentTarget;
      if(stageRecording){
        input.value=Number(player.position)||0;
        toast('请先停止并保存录音');
        return;
      }
      perform('seek',{seconds:Number(input.value)});
    });
    $('#musicRepeat').onclick=()=>perform('mode');setUiIcon($('#musicQueue'),'list');
    $('#musicQueue').onclick=()=>openPlaybackQueue();
    const miniQueue=button('',()=>openPlaybackQueue(!listenOnly));
    miniQueue.id='miniQueue';
    miniQueue.setAttribute('aria-label','播放列表');
    setUiIcon(miniQueue,'list');
    $('#miniPlayer').append(miniQueue);
    $('#musicMore').onclick=playerTools;
    $('#shuffleSongs').onclick=()=>perform('mode');
    $('#librarySort').onclick=()=>{const body=openTool('歌曲排序');['title','artist','album','duration','modified'].forEach((key,i)=>action(body,['歌名','歌手','专辑','时长','修改时间'][i],()=>{sortKey=key;if(filter?.type==='playlist')playlistSort[filter.id]={key,direction:sortDirection};save();sheet.close();renderLibrary()}));action(body,sortDirection===1?'改为降序':'改为升序',()=>{sortDirection*=-1;if(filter?.type==='playlist')playlistSort[filter.id]={key:sortKey,direction:sortDirection};save();sheet.close();renderLibrary()})};
    appRoot.querySelectorAll('[data-category]').forEach(b=>b.onclick=()=>{libraryCategory=b.dataset.category;libraryScope='all';filter=null;collectionDetail=null;appRoot.querySelectorAll('[data-category]').forEach(t=>t.setAttribute('aria-selected',String(t===b)));renderLibrary()});
    $('#collectionBack').onclick=()=>{filter=null;$('#songSearch').value='';renderLibrary()};$('#gridView').onclick=()=>{collectionView='grid';renderLibrary()};$('#listView').onclick=()=>{collectionView='list';renderLibrary()};
    $('#newPlaylist').onclick=()=>createPlaylist();
    const quickFilter=$('#libraryFilter');
    quickFilter.title='筛选歌曲或选择歌单';
    quickFilter.setAttribute('aria-label',quickFilter.title);
    quickFilter.onclick=()=>{
      const body=openTool('筛选歌曲或选择歌单');
      function show(scope,list){
        libraryCategory='songs';
        libraryScope=scope;
        filter=list?{type:'playlist',id:list.id,name:list.name}:null;
        $('#songSearch').value='';
        checkedSongs.clear();
        sheet.close();
        renderLibrary();
      }
      action(body,'全部歌曲',()=>show('all'));
      for(const list of listRows){
        const row=action(body,list.name,()=>show('all',list));
        if(filter?.type==='playlist' && filter.id===list.id){
          row.append(' ✓');row.setAttribute('aria-current','true');
        }
      }
    };
    $('#librarySelect').onclick=()=>{editMode=!editMode;appRoot.classList.toggle('edit-mode',editMode);checkedSongs.clear();$('#librarySelect').setAttribute('aria-pressed',String(editMode));renderLibrary()};
    $('#librarySettingsButton').onclick=quickSettings;
    const settingsItem=appRoot.querySelector('[data-drawer="settings"]');settingsItem.onclick=()=>{closeLibraryDrawer();appSettings()};
    appRoot.querySelector('[data-drawer="navidrome"]').onclick=()=>{
      closeLibraryDrawer();
      return navidromeEntry({openConnected:true,back:()=>sheet.close(),backLabel:'返回曲库'});
    };
    const recordings=button('我的录音',()=>{closeLibraryDrawer();recordingsSheet()});recordings.prepend(uiIcon('recordings'));settingsItem.before(recordings);
    const exitItem=appRoot.querySelector('[data-drawer="exit"]');exitItem.onclick=()=>{closeLibraryDrawer();perform(native?'exit':'pause')};
    $('#drawerImport').onclick=()=>{closeLibraryDrawer();addSongs()};
    appRoot.querySelector('[data-drawer="preparation-queue"]').onclick=()=>{
      closeLibraryDrawer();
      settingsPage('排队列表',()=>sheet.close(),'返回曲库');
      renderPreparationQueue();
      if(native)perform('separationStatus',{resumeWaiting:true}).then(data=>{if(data)updateSeparation(data)});
    };
    $('#deleteSongs').onclick=()=>{const body=openTool('从曲库隐藏');info(body,'仅隐藏选中歌曲，不删除手机原文件。');action(body,'确认隐藏',()=>{checkedSongs.forEach(id=>deletedSongs.add(id));checkedSongs.clear();sheet.close();renderLibrary()})};
  }
  async function shareSong(song){
    if(native){
      if(await perform('shareSong',{id:song.id})!==null)sheet.close();
      return;
    }
    const panel=openTool('分享歌曲');
    if(!song.url){info(panel,'这首歌曲的音频文件不可用。');return}
    const status=info(panel,'正在读取音频…');
    try{
      const response=await fetch(song.url);
      if(!response.ok)throw Error();
      const blob=await response.blob();
      const extension=({'audio/wav':'wav','audio/mpeg':'mp3','audio/ogg':'ogg','audio/flac':'flac','audio/mp4':'m4a'})[blob.type];
      const name=song.filename||song.path?.split(/[\\/]/).pop()||(extension?song.title+'.'+extension:song.title);
      const file=new File([blob],name,{type:blob.type});
      if(navigator.canShare?.({files:[file]})){
        status.remove();
        action(panel,'打开分享面板',async()=>{
          try{await navigator.share({files:[file]});sheet.close()}
          catch(error){if(error.name!=='AbortError')toast('无法打开系统分享')}
        });
      }else{
        status.textContent='当前浏览器可下载音频后分享。';
        action(panel,'下载音频',()=>download(name,file));
      }
    }catch{status.textContent='无法读取歌曲音频。'}
  }
  async function animatePreparationShortcut(songId,origin){
    const id=String(songId);
    if(preparationFlights.has(id)||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const sourceElement=origin??$('#libraryList').querySelector('[data-song-id="'+CSS.escape(id)+'"]');
    if(!sourceElement?.animate)return;
    const library=$('#libraryPage');
    const targetButton=library.hidden?$('#backToLibrary'):$('#libraryMenu');
    const bounds=appRoot.getBoundingClientRect();
    const source=sourceElement.getBoundingClientRect();
    const target=targetButton.getBoundingClientRect();
    if(!bounds.width || !bounds.height || !source.width || !target.width)return;
    const width=appRoot.clientWidth,height=appRoot.clientHeight;
    const scaleX=bounds.width/width,scaleY=bounds.height/height;
    // 在手机内容区内计算整条曲线，给直径 38px 的音符留出边距。
    const inside=(value,size)=>Math.max(19,Math.min(size-19,value));
    const x=inside((source.left+source.width/2-bounds.left)/scaleX,width);
    const y=inside((source.top+source.height/2-bounds.top)/scaleY,height);
    // 菜单图标滚出屏幕时，让缩小后的音符刚好越过左上角，由手机边界自然裁掉。
    const menuIcon=targetButton.querySelector('svg');
    const flyOut=!library.hidden&&(menuIcon||targetButton).getBoundingClientRect().bottom<=bounds.top;
    const endScale=.42;
    const outside=-19*endScale;
    const dx=(flyOut?outside:inside((target.left+target.width/2-bounds.left)/scaleX,width))-x;
    const dy=(flyOut?outside:inside((target.top+target.height/2-bounds.top)/scaleY,height))-y;
    const bendX=inside(x+dx*.14+Math.min(116,Math.abs(dy)*.52),width)-x;
    const bendY=inside(flyOut?Math.min(y*.5,x+bendX):y+dy*.82-18,height)-y;

    const cue=document.createElement('div');
    cue.className='preparation-flight';
    cue.inert=true;
    cue.setAttribute('aria-hidden','true');
    cue.style.left=(x+appRoot.scrollLeft)+'px';
    cue.style.top=(y+appRoot.scrollTop)+'px';
    const snapshot=sourceElement.matches('.library-song')?sourceElement.cloneNode(true):null;
    if(snapshot){
      snapshot.removeAttribute('data-song-id');
      snapshot.style.width=sourceElement.offsetWidth+'px';
      snapshot.style.height=sourceElement.offsetHeight+'px';
      snapshot.style.padding=getComputedStyle(sourceElement).padding;
      cue.append(snapshot);
    }
    const note=uiIcon('note');
    cue.append(note);
    appRoot.append(cue);
    preparationFlights.add(id);

    try{
      if(snapshot){
        const collapse={duration:220,easing:'cubic-bezier(.45,0,.23,1)',fill:'forwards'};
        snapshot.animate([{opacity:1,scale:'1'},{opacity:0,scale:'.56'}],collapse);
        note.animate([{opacity:0,offset:0},{opacity:0,offset:.45},{opacity:1,offset:1}],collapse);
        await cue.animate([
          {width:source.width/scaleX+'px',height:source.height/scaleY+'px',borderRadius:'6px',backgroundColor:'#1b2520'},
          {width:'38px',height:'38px',borderRadius:'19px',backgroundColor:'#48f5a4'}
        ],collapse).finished;
      }

      const frames=Array.from({length:25},(_,index)=>{
        const t=index/24;
        const along=t*t;
        const bend=2*(1-t)*t;
        const left=dx*along+bendX*bend;
        const top=dy*along+bendY*bend;
        return {
          transform:`translate(-50%, -50%) translate(${left}px,${top}px) scale(${1-(1-endScale)*along})`,
          opacity:flyOut?1:Math.min(1,(1-t)*10)
        };
      });
      await cue.animate(frames,{duration:640,easing:'cubic-bezier(.28,.06,.38,1)',fill:'forwards'}).finished;
      if(flyOut)return;
      menuIcon?.animate([
        {transform:'scale(1)',color:'inherit'},
        {transform:'scale(1.2)',color:'var(--player-accent,#00e887)',offset:.35},
        {transform:'scale(1)',color:'inherit'}
      ],{duration:240,easing:'ease-out'});
    }finally{
      cue.remove();
      preparationFlights.delete(id);
    }
  }

  function songMoreButton(label, listener) {
    const more = button('',listener);
    setUiIcon(more,'more');
    more.className = 'song-more';
    more.setAttribute('aria-label',label);
    more.setAttribute('aria-haspopup','dialog');
    return more;
  }

  function appendLocalSongActions(body,song){
    action(body,'加入歌单',()=>selectPlaylist(song.id));
    action(body,'修改歌曲信息',()=>editSongInformation(song));
    action(body,'分享',()=>shareSong(song));
    action(body,'设为铃声',()=>{
      const panel=openTool('设为铃声');
      action(panel,'确认设为手机铃声',()=>native ? perform('ringtone',{id:song.id}) : toast('请在安卓版设置手机铃声'));
    });
    action(body,'移除',()=>{
      const panel=openTool('从曲库移除');
      const summary=takeElement('div','removal-song');
      summary.id='removalSong';
      summary.dataset.userText='true';
      const art=takeElement('span','mini-cover');
      cover(art,song);
      const details=takeElement('div','removal-details');
      details.append(takeElement('strong','',displaySongTitle(song)),
        takeElement('span','',song.artist?.trim()||'未知歌手'));
      summary.append(art,details);
      panel.append(summary);
      info(panel,'保留原音频，可在「导入音乐」恢复。').id='removalHint';
      const actions=takeElement('div','removal-actions');
      panel.append(actions);
      const cancel=button('取消',()=>sheet.close());
      cancel.setAttribute('aria-describedby','toolTitle removalSong removalHint');
      const remove=button('确认移除',async()=>{
        if(await saveWebSetting('hiddenIds',[...new Set([...webSettings.hiddenIds,song.id])])){
          sheet.close();renderLibrary();toast('已从曲库移除');
        }
      });
      remove.className='removal-confirm';
      const deleteFile=button('删除原文件',()=>{
        if(!native){
          if(!panel.querySelector('[role="status"]')){
            const hint=takeElement('p','','请在安卓版操作，预览不会删除文件。');
            cancel.before(hint);
            hint.setAttribute('role','status');
            hint.scrollIntoView({block:'nearest'});
          }
          return;
        }
        const confirm=openTool('删除原文件');
        info(confirm,'删除手机上的这首原始音频，系统还会要求确认。');
        action(confirm,'继续到系统确认',async()=>{
          const result=await perform('deleteAudio',{id:song.id});
          if(result?.message)toast(result.message);
        });
      });
      deleteFile.className='removal-delete';
      actions.append(remove,deleteFile,cancel);
      cancel.focus({preventScroll:true});
    });
  }

  function songActions(song, anchor){
    const body = openTool(song.title);
    $('#toolTitle').dataset.userText = 'true';
    sheet.classList.add('song-dropdown');
    const online=isNavidromeSong(song);
    const needsPreparation=!listenOnly&&!hasPlayableAccompaniment(song);
    const nextLabel=listenOnly?'下一首播放':'下一首演唱';
    if(!needsPreparation&&(!online||listenOnly)){
      action(body,nextLabel,async()=>{
        if(await perform('enqueue',{id:song.id,next:true})!==null){sheet.close();toast('已设为'+nextLabel)}
      });
    }
    if(!online||listenOnly)action(body,'加入播放队列',async()=>{
      if(await perform('enqueue',{id:song.id})!==null){sheet.close();toast('已加入播放队列')}
    });
    if(online){
      action(body,'歌曲信息',()=>{
        const panel=openTool(song.title);
        $('#toolTitle').dataset.userText='true';
        info(panel,songSubtitle(song,false)).dataset.userText='';
        info(panel,'Navidrome · '+(downloadedCloudIds.has(song.navidromeId||song.id)?'已下载':'云端'));
        info(panel,hasPlayableAccompaniment(song)?'伴奏已就绪':'准备演唱时会优先使用已下载的音频，缺少的部分从云端读取。');
      });
    }else appendLocalSongActions(body,song);
    const label=hasPlayableAccompaniment(song)?'开始K歌':'演唱素材准备';
    const karaokeAction=action(body,label,async()=>{
      const current=findPlayerTrack(song.id)||song;
      if(!hasPlayableAccompaniment(current)){
        sheet.close();
        requestPreparation(current);
        return;
      }
      if(await startKaraoke(current.id))sheet.close();
    });
    if(!listenOnly)body.prepend(karaokeAction);
    if(hasPlayableAccompaniment(song))karaokeAction.after(action(body,'重新生成K歌素材',()=>{
      sheet.close();
      requestPreparation(findPlayerTrack(song.id)||song,null,{regenerate:true});
    }));
    positionSongDropdown(anchor.getBoundingClientRect());
    body.querySelector('button').focus({preventScroll:true});
  }

  function positionSongDropdown(trigger, menu = sheet) {
    const layer = menu.parentElement.getBoundingClientRect();
    const scale = layer.height / menu.parentElement.clientHeight;
    const below = (trigger.bottom - layer.top) / scale;
    const above = (trigger.top - layer.top) / scale - menu.offsetHeight;
    const position = below + menu.offsetHeight <= menu.parentElement.clientHeight - 8 ? below : above;
    menu.style.setProperty('--song-menu-top', position + 'px');
    menu.style.setProperty('--song-menu-right', (layer.right - trigger.right) / layer.width * 100 + '%');
  }

  function createPlaylist(songIds){
    const body=openTool(songIds?.length?'保存为新歌单':'新建歌单');
    const name=input(body,'歌单名称');
    name.maxLength=100;
    const submit=action(body,'创建',async()=>{
      const title=name.value.trim();
      if(!title)return toast('请输入歌单名称');
      submit.disabled=true;
      try{
        if(await perform('playlistCreate',{name:title,songs:songIds||[]})===null)return;
        const created=listRows.find(list=>list.name===title);
        if(!created){sheet.close();toast('歌单已创建');return}
        if(songIds?.length){sheet.close();toast('已保存到「'+title+'」')}
        else addPlaylistSongs(created.id);
      }finally{submit.disabled=false}
    });
    name.addEventListener('keydown',event=>{if(event.key==='Enter')submit.click()});
    name.focus();
  }

  function addPlaylistSongs(id){
    const list=listRows.find(item=>item.id===id);
    if(!list)return;
    const body=openTool('添加歌曲');
    const search=input(body,'搜索歌名或歌手','','search');
    const selected=new Set(), existing=new Set(list.songs);
    const submit=action(body,'添加所选歌曲',async()=>{
      submit.disabled=true;
      const latest=listRows.find(item=>item.id===id);
      if(!latest)return toast('歌单不存在');
      const songs=Array.from(new Set([...latest.songs,...selected]));
      if(await perform('playlistSave',{...latest,songs})!==null){
        sheet.close();toast('已添加到「'+latest.name+'」');
      }else submit.disabled=false;
    });
    submit.disabled=true;
    const rows=document.createElement('div');body.append(rows);
    function draw(){
      rows.replaceChildren();
      const query=search.value.trim().toLowerCase();
      for(const song of tracks){
        if(![song.title,song.artist].some(value=>String(value||'').toLowerCase().includes(query)))continue;
        const label=document.createElement('label'), box=document.createElement('input');
        label.className='playlist-pick';box.type='checkbox';
        box.disabled=existing.has(song.id);box.checked=box.disabled||selected.has(song.id);
        box.onchange=()=>{
          if(box.checked)selected.add(song.id);else selected.delete(song.id);
          submit.disabled=!selected.size;
          submit.textContent=selected.size?'添加所选歌曲（'+selected.size+'）':'添加所选歌曲';
        };
        label.append(box,[song.title,song.artist,box.disabled?'已加入':''].filter(Boolean).join(' · '));rows.append(label);
      }
      if(!rows.childElementCount)info(rows,query?'没有匹配的歌曲':'曲库暂无歌曲');
    }
    search.oninput=draw;draw();
  }
  function selectPlaylist(id) {
    const body = openTool('添加到歌单');
    sheet.classList.add('playlist-picker');
    action(body, '新建歌单', () => createPlaylist([id]));
    for (const list of listRows) {
      const added = list.songs.includes(id);
      const row = action(body, added && list.id !== '1' ? list.name + ' · 已添加' : list.name, async () => {
        const current = listRows.find(item => item.id === list.id);
        if (!current) return toast('歌单已删除');
        row.disabled = true;
        if (!current.songs.includes(id) &&
            await perform('playlistSave', {...current, songs: [...current.songs, id]}) === null) {
          row.disabled = false;
          return;
        }
        if (row.isConnected && sheet.open) sheet.close();
        toast('已添加到「' + current.name + '」');
      });
      row.classList.add('playlist-membership');
      row.append(uiIcon(added ? 'heart-filled' : 'heart'));
      row.disabled = added;
    }
  }
  function playlistActions(id){const list=listRows.find(l=>l.id===id);if(!list)return;const body=openTool('管理歌单');const name=input(body,'名称',list.name);action(body,'保存名称',()=>perform('playlistSave',{...list,name:name.value}));action(body,'导出 M3U',()=>download(list.name+'.m3u','#EXTM3U\n'+list.songs.map(id=>{const t=track(id);return '#EXTINF:'+Math.floor(t?.duration||0)+','+(t?.title||id)+'\n'+(t?.path||id)}).join('\n')));action(body,'移除歌曲',()=>{const b=openTool('移除歌单歌曲');list.songs.forEach(id=>action(b,track(id)?.title||id,async()=>{await perform('playlistSave',{...list,songs:list.songs.filter(s=>s!==id)});sheet.close()}))});if(list.id!=='1')action(body,'删除歌单',()=>{const b=openTool('确认删除歌单');info(b,'只删除歌单，不删除歌曲文件。');action(b,'确认删除',async()=>{await perform('playlistDelete',{id});sheet.close();filter=null;renderLibrary()})})}
  function bytesLabel(value){return (Number(value||0)/1024/1024).toFixed(1)+' MB'}
  const queueKinds = {
    separation: '准备K歌素材',
    pitch: '分析原唱音高',
    lyrics: '生成或对齐歌词',
    correction: '修正演唱音准'
  };
  let examplePaused = false;
  const queueExamples = [
    {sample:0,title:'午后练习', kind:'separation', percent:42, state:'running'},
    {title:'回家路上 · 第 2 次录音', kind:'correction', state:'running'},
    {sample:1,title:'夜间合唱练习', kind:'separation', state:'waiting'},
    {sample:2,title:'周末试唱', kind:'separation', state:'waiting'}
  ];
  async function cancelQueueTask(task, demo) {
    if (demo) {
      const index = queueExamples.indexOf(task.exampleTask || task);
      if (index < 0) return;
      queueExamples.splice(index,1);
      if (task.kind === 'separation') {
        examplePaused = false;
        const next = queueExamples.find(item => item.state === 'waiting');
        if (next) Object.assign(next,{state:'running',percent:0});
      }
    } else if (task.kind === 'correction') {
      return cancelTakeCorrection(task.id);
    } else if (native) {
      const accepted = await perform('separationCancel',
        {id:task.id,lyricsOnly:!!task.lyricsOnly});
      if (accepted) toast('正在取消');
      return;
    } else if (task.kind === 'lyrics') {
      lyricJobs.get(task.media)?.abort();
      lyricJobs.delete(task.media);
    } else if (previewActive?.id === task.id) {
      previewActive.accompaniment = undefined;
      previewActive = null;
      advancePreviewQueue();
    }
    renderLibrary();
    renderPreparationQueue();
  }
  function preparationTasks() {
    const active = native ? separationState?.task : previewActive && {
      ...previewActive.accompaniment, songId:previewActive.id, title:previewActive.title
    };
    const waiting = native ? separationState?.queue || [] : previewQueue;
    const songTitle = task => task.title || tracks.find(song => String(song.id) === String(task.songId))?.title || '未知歌曲';
    const tasks = [];
    const stages = {queued:'准备中', downloading:'下载模型', installing:'安装模型', decoding:'解码中',
      generating:'', verifying:'校验中', lyrics:active?.message, lyricsFailed:'歌词识别失败', paused:'已暂停', failed:'处理失败'};
    if (active && Object.hasOwn(stages, active.status)) {
      const held = ['paused','failed','lyricsFailed'].includes(active.status);
      const kind = ['lyrics','lyricsFailed'].includes(active.status) ? 'lyrics' : 'separation';
      tasks.push({id:active.songId, title:songTitle(active), kind, controllable:true, state:held?'held':'running',
        detail:stages[active.status], simulated:!native, percent:(active.status === 'generating' || (!native && active.status === 'paused'))
          ? Math.floor(Math.max(0, Math.min(1, Number(active.progress)||0))*100) : undefined});
    }
    for (const song of native ? separationState?.held || [] : []) {
      tasks.push({id:song.id,title:songTitle(song),kind:'separation',state:'held',detail:song.message});
    }
    const existingLyrics = native && separationState?.existingLyricsTask;
    if (existingLyrics) {
      const held = existingLyrics.status !== 'lyrics';
      tasks.push({id:existingLyrics.songId,title:songTitle(existingLyrics),kind:'lyrics',lyricsOnly:true,controllable:true,
        state:held?'held':'running',detail:existingLyrics.message});
    }
    for (const song of lyricJobs.keys()) tasks.push({id:song.id,title:song.title,media:song,kind:'lyrics',state:'running',simulated:!!song.example});
    for (const {row,progress} of correctionJobs.values())
      tasks.push({id:row.id,title:row.title,media:row,kind:'correction',state:'running',simulated:!!row.example,percent:progress?.percent});
    for (const song of waiting) tasks.push({id:song.songId ?? song.id, title:songTitle(song), kind:'separation', state:'waiting', simulated:!native});
    return tasks;
  }
  function renderPreparationQueue() {
    const current = preparationTasks();
    const entry = appRoot.querySelector('[data-drawer="preparation-queue"]');
    const demo = !native && !current.length;
    const visibleTasks = demo ? queueExamples : current;
    const count = visibleTasks.filter(task => task.state !== 'held').length;
    const menu = $('#libraryMenu');
    const description = count+(demo?' 项模拟任务':' 项待处理任务');
    for (const button of [entry,menu]) {
      let badge = button.querySelector('.queue-drawer-count');
      if (count && !badge) {
        badge = takeElement('span','queue-drawer-count');
        button.append(badge);
      }
      if (badge) {
        badge.hidden = !count;
        badge.textContent = count || '';
        badge.setAttribute('aria-label',description);
      }
    }
    if (count) menu.setAttribute('aria-description',description);
    else menu.removeAttribute('aria-description');
    if (!sheet.open || sheet.dataset.title !== '排队列表') return;
    const body = $('#toolBody');
    let tasks = current;
    if (demo) {
      const withCovers = tracks.filter(song => song.cover);
      const samples = [...withCovers, ...tracks.filter(song => !song.cover)];
      tasks = queueExamples.map(task => task.kind === 'correction' ? task :
        {...task, exampleTask:task, media:samples[task.sample], ...(examplePaused && task.state === 'running'
          ? {state:'held', detail:'已暂停'} : {})});
    }
    body.replaceChildren();
    if (!tasks.length) {
      info(body,'当前没有处理或等待的任务');
      return;
    }
    const sections = [
      ['running','正在准备的歌曲'], ['waiting','等待准备的歌曲'],
      ['held','已中断的歌曲'], ['correction','正在修音的录音']
    ];
    for (const [state,heading] of sections) {
      const groups = new Map();
      for (const task of tasks) {
        if ((task.kind === 'correction' ? 'correction' : task.state) !== state) continue;
        const key = task.id == null ? task : String(task.id);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
      }
      if (!groups.size) continue;
      const section = takeElement('section','queue-section');
      const header = takeElement('h3','queue-heading',heading);
      header.append(takeElement('span','queue-count',groups.size+(state==='correction'?' 条':' 首')));
      const list = takeElement(state === 'waiting'?'ol':'ul','queue-rows');
      Array.from(groups.values()).forEach((steps,index) => {
        const task = steps[0];
        const recording = task.kind === 'correction';
        const media = task.media || tracks.find(song => String(song.id) === String(task.id)) || task;
        const progress = Number.isFinite(task.percent);
        const row = takeElement('li',recording ? 'queue-task' : 'queue-task queue-song-task');
        const art = recording ? takeArtwork(media) : takeElement('span','mini-cover');
        if (!recording) cover(art,media);
        const copy = takeElement('div','queue-copy');
        const name = takeElement('strong','',recording ? task.title : displaySongTitle(media));
        name.dataset.userText = '';
        copy.append(name);
        const artist = media.artist || (recording ? sourceSong(media).artist : '');
        if (artist) {
          const credits = takeElement('small','queue-artist',artist);
          credits.dataset.userText = '';
          copy.append(credits);
        }
        for (const step of steps) {
          const label = queueKinds[step.kind];
          copy.append(takeElement('small','',[label,step.detail,step.simulated?'模拟':''].filter(Boolean).join(' · ')));
        }
        row.append(art,copy);
        if (state === 'waiting') row.append(takeElement('small','queue-position','第 '+(index+1)+' 位'));
        const canControl = state !== 'waiting' && steps.find(step => step.kind === 'separation' || step.controllable);
        const running = state === 'running' || recording;
        if (running || progress || canControl || (native && state === 'waiting')) {
          const controls = takeElement('div','queue-controls');
          if (running) {
            const cancel = button('取消', async () => {
              cancel.disabled = true;
              try { await cancelQueueTask(task,demo); }
              finally { cancel.disabled = false; }
            });
            cancel.className = 'queue-control queue-cancel';
            cancel.setAttribute('aria-label',(recording?'取消修音 ':'取消准备 ')+name.textContent);
            controls.append(cancel);
          }
          if (native && state === 'waiting') {
            const cancel = button('取消', async () => {
              cancel.disabled = true;
              const data = await perform('separationCancelWaiting',{id:task.id});
              if (data) updateSeparation(data);
              cancel.disabled = false;
            });
            cancel.className = 'queue-control queue-cancel';
            cancel.setAttribute('aria-label','取消准备 '+name.textContent);
            controls.append(cancel);
          }
          if (canControl) {
            const held = state === 'held';
            const label = held ? '继续或重试' : '暂停生成';
            const control = button('', () => {
              if (native) return perform(held?'separationStart':'separationPause',{id:canControl.id,lyricsOnly:!!canControl.lyricsOnly});
              if (demo) examplePaused = !held;
              else if (previewActive) previewActive.accompaniment.status = held ? 'generating' : 'paused';
              renderLibrary();
              renderPreparationQueue();
            });
            control.className = 'queue-control';
            control.setAttribute('aria-label',label);
            control.title = label;
            control.append(uiIcon(held ? 'play' : 'pause'));
            controls.append(control);
          }
          if (progress) {
            const ring = takeElement('span','queue-progress-ring',task.percent+'%');
            ring.style.setProperty('--queue-progress',task.percent+'%');
            ring.setAttribute('role','progressbar');
            ring.setAttribute('aria-label',name.textContent+(recording?'修音进度':'K歌素材准备进度'));
            ring.setAttribute('aria-valuenow',String(task.percent));
            controls.append(ring);
          }
          row.append(controls);
        }
        list.append(row);
      });
      section.append(header,list);
      body.append(section);
    }
  }
  function updateSeparation(data){
    const previous=JSON.stringify(separationState);separationState=data;
    if(previous!==JSON.stringify(data)){renderLibrary();renderPreparationQueue()}
    if(separationRevision!==data.revision){
      const old=separationRevision;
      separationRevision=data.revision;
      if(native&&old!==null){
        void refreshLibrary();
        if(cloudSongs.length)void refreshCloudDownloadBadges();
      }
    }
  }
  sheet.addEventListener('close',()=>{if (!sheet.open) { clearRecordingAudio(); sheet.removeAttribute('aria-busy'); }});
  let selectedModel='demucs-htdemucs-onnx';
  fetch('/app/separation-model.json').then(r=>{if(!r.ok)throw Error('无法读取内置模型清单');return r.json()}).then(data=>{if(!data.models.some(m=>m.id===selectedModel))selectedModel=data.defaultModel;if(!native)refreshDevAccompaniment();return data}).catch(()=>null);
  function refreshDevAccompaniment(){
    tracks.forEach(song=>{if(song.accompanimentByModel)song.accompaniment=song.accompanimentByModel[selectedModel]});
    renderLibrary();
    syncMiniMode();
    if (!listenOnly) for (const song of tracks) void prepareKaraokeLyrics(song);
  }
  function requestPreparation(song,source,{regenerate=false}={}){
    if(!song?.id)return toast('请先选择歌曲');
    if(!regenerate&&hasPlayableAccompaniment(song))return startKaraoke(song.id);
    if(!native){
      if(!regenerate&&song.accompanimentByModel)return toast('当前模型的音轨尚未准备好');
      if(previewActive?.id===song.id||previewQueue.some(item=>item.id===song.id))return;
      if(song.accompaniment?.status==='ready'&&song.accompaniment.simulated)return;
    }
    void animatePreparationShortcut(song.id,source);
    if(native)return perform('separationStart',{id:song.id,regenerate});
    enqueuePreview(regenerate?{...song,regenerationSource:song}:song);
  }
  const previewQueue=[];
  let previewActive=null;
  setInterval(()=>{
    if(native||!previewActive||previewActive.accompaniment.status !== 'generating')return;
    const state=previewActive.accompaniment;
    state.progress=Math.min(1,(state.progress||0)+.025);
    if(state.progress>=1){
      state.status='ready';
      state.simulated=true;
      if(previewActive.regenerationSource?.navidromeDemo)previewActive.regenerationSource.accompaniment=state;
      if(previewActive.regenerationSource)void prepareKaraokeLyrics(previewActive.regenerationSource,{regenerate:true});
      previewActive=null;
      advancePreviewQueue();
    }
    renderLibrary();
    renderPreparationQueue();
  },250);
  function advancePreviewQueue(){
    if(previewActive||!previewQueue.length)return;
    previewActive=previewQueue.shift();
    previewActive.accompaniment={status:'generating',progress:0,simulated:true};
    previewQueue.forEach((song,index)=>song.accompaniment={status:'queued',position:index+1,simulated:true});
  }
  function enqueuePreview(song){
    song.accompaniment={status:'queued',position:previewQueue.length+1,simulated:true};
    previewQueue.push(song);
    advancePreviewQueue();
    renderLibrary();renderPreparationQueue();
  }
  function playerTools(){const body=openTool('播放设置');action(body,'将队列保存为歌单',async()=>{
    const songs=await perform('queue');
    if(!Array.isArray(songs)||!body.closest('dialog[open]')||sheet.dataset.title!=='播放设置')return;
    if(!songs.length)return toast('播放队列为空');
    if(songs.some(isNavidromeSong))return toast('云端歌曲暂不支持保存到本地歌单');
    createPlaylist(Array.from(new Set(songs.map(song=>song.id))));
  });action(body,'播放速度',()=>{const b=openTool('播放速度');[.5,.75,1,1.25,1.5,2].forEach(value=>action(b,value+'×',()=>perform('speed',{value})))});action(body,'睡眠定时',()=>{const b=openTool('定时停止');[0,15,30,45,60,90].forEach(minutes=>action(b,minutes?minutes+' 分钟':'取消定时',()=>perform('sleep',{minutes})))});action(body,'均衡器',equalizerSheet);action(body,'重新搜索歌词',()=>perform('lyricsReload'));action(body,'歌词来源与优先级',lyricSources);action(body,'导入歌词',()=>pickFiles('.lrc,.txt',importLyrics));action(body,'歌词时间偏移',()=>{const b=openTool('歌词偏移');const offset=input(b,'偏移秒数',String(lyricOffset),'number');action(b,'应用',()=>{const n=Number(offset.value);if(Number.isFinite(n)&&Math.abs(n)<=600){if(native){perform('lyricsOffset',{seconds:n});lyricOffset=0}else{lyricOffset=n;const current=tracks.find(t=>t.id===activeId);if(current){current.lyricOffset=n;persistFile(current,browserFiles.get(activeId))}}sheet.close()}else toast('请输入 -600 到 600 秒')})});
    body.querySelector('button')?.focus({preventScroll:true});
  }
  async function equalizerSheet(){const eq=await perform('eq');if(!eq)return;const body=openTool('均衡器');if(native&&!eq.values.length){info(body,'当前设备使用系统音效控制面板。');action(body,'打开系统均衡器',()=>perform('eqSystem'));return}const enabled=input(body,'启用','','checkbox');enabled.checked=eq.enabled;enabled.onchange=()=>perform('eqSave',{enabled:enabled.checked});eq.values.forEach((band,index)=>{const slider=input(body,Math.round(band.hz/1000)+' Hz',band.level,'range');slider.min=eq.min;slider.max=eq.max;slider.step=100;slider.onchange=()=>perform('eqSave',{enabled:enabled.checked,band:index,level:Number(slider.value)})});}

  async function lyricSources(){
    const sources=await perform('lyricSources');if(!sources)return;
    const body=openTool('歌词来源');sources.forEach(source=>action(body,source.name,()=>perform('lyricSource',{id:source.id})));
    action(body,'调整自动搜索优先级',async()=>{const values=await perform('lyricPriority');if(!values)return;const b=openTool('歌词优先级');const order=Array.isArray(values)?values:[];const names={Embedded:'内嵌歌词',Local:'本地歌词',Kugou:'酷狗歌词',Netease:'网易歌词',Qq:'QQ歌词',Ignore:'不再搜索'};function redraw(){b.replaceChildren();order.forEach((id,index)=>{const row=document.createElement('div');row.className='tool-row';row.append(document.createTextNode(names[id]||id));if(index>0)row.append(button('上移',()=>{[order[index-1],order[index]]=[order[index],order[index-1]];redraw()}));b.append(row)});action(b,'保存优先级',()=>perform('lyricPrioritySave',{sources:order}))}redraw()});
  }
  const settingsCategories=[
    ['common','常规','常规功能与语言','tune'],['play','播放','播放方式与音频焦点','play'],
    ['navidrome','连接 Navidrome','浏览和播放远程曲库','server'],
    ['library','曲库','曲库展示与排序方式','library'],
    ['playing','播放界面','播放界面布局、封面显示与下载','screen'],
    ['lyric','歌词','桌面歌词、状态栏歌词与歌词来源','lyric'],
    ['notification','通知栏','媒体通知样式与背景','notification'],
    ['other','其他','均衡器、更新与应用信息','info']
  ];
  function settingsPage(title,back=()=>sheet.close(),backLabel=title==='设置'?'返回曲库':'返回设置'){
    const body = openTool(title), close = $('#toolClose');
    sheet.classList.add('settings-page');
    setUiIcon(close, 'back');
    close.setAttribute('aria-label', backLabel);
    close.onclick = () => {
      back();
      if (sheet.open && sheet.dataset.title !== title) enterScreen(body, -14);
    };
    return body;
  }
  function quickSettings(){
    const body=openTool('简单设置');
    const keepScreen=input(body,'屏幕常亮','','checkbox');keepScreen.setAttribute('role','switch');keepScreen.checked=!!playbackPrefs['屏幕常亮'];
    keepScreen.onchange=async()=>{await savePlayback('屏幕常亮',keepScreen.checked,false);keepScreen.checked=!!playbackPrefs['屏幕常亮']};
    const online=input(body,'显示云端歌曲','','checkbox');
    online.setAttribute('role','switch');
    online.checked=showCloudSongs();
    online.onchange=()=>{
      playbackPrefs['显示云端歌曲']=online.checked;
      delete playbackPrefs['显示在线歌曲'];
      save();
      renderLibrary();
    };
    const downloadedBadge=input(body,'显示已下载标记','','checkbox');
    downloadedBadge.setAttribute('role','switch');
    downloadedBadge.checked=playbackPrefs['显示已下载标记']!==false;
    downloadedBadge.onchange=()=>{
      playbackPrefs['显示已下载标记']=downloadedBadge.checked;
      save();
      paintCloudDownloadBadges();
    };
    const albumName=input(body,'显示专辑名','','checkbox');albumName.checked=playbackPrefs['显示专辑名']!==false;
    albumName.onchange=()=>{playbackPrefs['显示专辑名']=albumName.checked;save();renderLibrary()};
    const duration=input(body,'显示歌曲时长','','checkbox');
    duration.setAttribute('role','switch');
    duration.checked=playbackPrefs['显示歌曲时长']!==false;
    duration.onchange=()=>{
      playbackPrefs['显示歌曲时长']=duration.checked;
      save();
      renderLibrary();
    };

  }
  function addSongs(){
    const body=settingsPage('导入音乐');
    sheet.classList.add('import-page');
    $('#toolClose').setAttribute('aria-label','返回曲库');
    const scan=action(body,'扫描手机音乐',()=>scanMusicFolder());
    const scanHint=document.createElement('small');
    scanHint.textContent='选择文件夹，扫描其中的歌曲';
    scan.append(scanHint);
    const size=input(body,'忽略小于以下大小的音频（KB）',String(playbackPrefs['扫描最小大小KB']??0),'range');
    size.min='0';
    size.max='102400';
    size.step='1';
    const sizeValue=document.createElement('output');
    size.parentElement.classList.add('scan-size-field');
    size.before(sizeValue);
    const updateSize=()=>{sizeValue.textContent=Number(size.value)===0?'不限制':size.value+' KB'};
    size.oninput=updateSize;
    updateSize();
    size.onchange=async()=>{
      const value=Number(size.value);
      if(!Number.isInteger(value)||value<0||value>102400)return toast('请输入0到102400之间的整数');
      await savePlayback('扫描最小大小KB',value,true);
    };
    if(native)perform('playbackOptions').then(data=>{
      if(data&&size.isConnected){size.value=String(data['扫描最小大小KB']??0);updateSize();}
    });
    const heading=document.createElement('h3');
    heading.textContent='导入其他歌曲';
    body.append(heading);
    renderImportChoices(body);
    const playlistImport=action(body,'导入歌单',()=>{
      const page=settingsPage('导入歌单');
      action(page,'选择歌单文件',()=>pickFiles('.m3u,.m3u8,.json',importPlaylist));
      action(page,'导出歌单',()=>{
        const exportPage=settingsPage('导出歌单');
        listRows.forEach(list=>action(exportPage,list.name,()=>download(list.name+'.m3u','#EXTM3U\n'+list.songs.map(id=>tracks.find(t=>t.id===id)?.path||id).join('\n'))));
      });
    });
    const playlistImportHint=document.createElement('small');
    playlistImportHint.textContent='选择歌单文件，用曲库里已有的歌曲创建歌单';
    playlistImport.append(playlistImportHint);
    playlistImport.prepend(uiIcon("playlist-picker"));playlistImport.classList.add("import-entry");

    const options=document.createElement('section');
    options.className='import-scan-options';
    const title=document.createElement('h3');
    title.textContent='扫描设置';
    options.append(title);
    body.append(options);
    action(options,'黑名单',()=>settingEntry(body,'黑名单')).prepend(uiIcon('filter'));
    action(options,'恢复已移除歌曲',async()=>{if(await saveWebSetting('hiddenIds',[])){deletedSongs.clear();if(native)await refreshLibrary();renderLibrary();toast('已恢复曲库隐藏歌曲')}}).prepend(uiIcon('history'));

  }
  function importOtherSongs(){
    const body=openTool('导入音乐');
    renderImportChoices(body);
  }
  function renderImportChoices(body){
    const choices=[
      ['copy','复制到音乐库','保留原文件，另存一份到音乐库'],
      ['move','移动到音乐库','校验复制成功后删除原文件'],
      ['link','链接原文件','使用原位置的歌曲，保留访问权限']
    ];
    const group=document.createElement('fieldset');
    group.className='import-methods';
    const legend=document.createElement('legend');
    legend.textContent='导入方式';
    group.append(legend);
    body.append(group);
    let selectedMode='copy';
    choices.forEach(([mode,title,description])=>{
      const row=document.createElement('label');
      const radio=document.createElement('input');
      radio.type='radio';
      radio.name='import-method';
      radio.value=mode;
      radio.checked=mode===selectedMode;
      radio.onchange=()=>{selectedMode=mode};
      const copy=document.createElement('span');
      const name=document.createElement('strong');
      name.textContent=title;
      const detail=document.createElement('small');
      detail.textContent=description;
      copy.append(name,detail);
      row.append(radio,copy);
      group.append(row);
    });
    const songImport=action(body,'导入歌曲',()=>{
      if(native)return perform('importAudio',{mode:selectedMode});
      if(selectedMode!=='copy')return toast('请在安卓应用中使用此导入方式');
      pickFiles('audio/*',importFiles,true);
    });
    const songImportHint=document.createElement('small');
    songImportHint.textContent='选择音频文件，把歌曲添加到曲库';
    songImport.append(songImportHint);
    songImport.prepend(uiIcon("note"));songImport.classList.add("import-entry");

  }
  function appSettings(){
    const body=settingsPage('设置');
    settingsCategories.forEach(([id,title,description,icon])=>{
      const row=action(body,'',()=>settingCategory(id));row.classList.add('setting-category');
      const art=uiIcon(icon);
      const copy=document.createElement('span'),name=document.createElement('strong'),desc=document.createElement('small');name.textContent=title;desc.textContent=description;copy.append(name,desc);row.append(art,copy);
    });
  }
  let wakeLock,visualSong='',settingsPaintPending=false;
  const fontBases=new WeakMap(),languageText=new WeakMap();
  const sourceRecords=saved.sourceRecords||{};
  async function savePlayback(name,value,options){
    if(native&&await perform(options?'playbackOptionSave':'playbackSettingSave',{name,value})===null)return;
    playbackPrefs[name]=value;save();applyWebSettings();renderLibrary();
  }
  function applyWebSettings(){
    // 色彩入口已移除，统一恢复应用黑绿主题，避免旧配置持续覆盖界面。
    webSettings.darkTheme='always_on';webSettings.blackTheme=true;webSettings.primaryColor='#00e887';webSettings.secondaryColor='#00e887';
    const dark=webSettings.darkTheme==='always_on'||(webSettings.darkTheme==='follow_system'&&matchMedia('(prefers-color-scheme: dark)').matches);appRoot.dataset.uiTheme=dark?(webSettings.blackTheme?'black':'dark'):'light';appRoot.style.setProperty('--player-accent',webSettings.primaryColor);appRoot.style.setProperty('--player-secondary',webSettings.secondaryColor);
    if(webSettings.bottom!==0)webSettings.bottom=3;
    appRoot.dataset.playerBackground=String(webSettings.playerBackdrop);appRoot.dataset.playerBottom=String(webSettings.bottom);
    appRoot.style.setProperty('--cover-speed',(300/webSettings.animationSpeed)+'ms');
    sourceNext.hidden=webSettings.bottom!==0;
    if(!native&&'wakeLock' in navigator){if(playbackPrefs['屏幕常亮']&&!document.hidden&&!wakeLock)navigator.wakeLock.request('screen').then(lock=>{wakeLock=lock;lock.addEventListener('release',()=>wakeLock=null)}).catch(()=>{});else if(!playbackPrefs['屏幕常亮']&&wakeLock){wakeLock.release();wakeLock=null}}
    paintSettings();
  }
  function paintSettings(){
    if(settingsPaintPending)return;settingsPaintPending=true;
    queueMicrotask(()=>{settingsPaintPending=false;
      const locale=webSettings.language===0?(navigator.language.startsWith('zh')?(navigator.language.includes('TW')?'zh-TW':'zh-CN'):navigator.language.startsWith('ja')?'ja':'en'):['','zh-CN','zh-TW','en','ja'][webSettings.language];
      const dictionary=window.PlayerTranslations?.[locale]||{};appRoot.lang=locale;
      const walker=document.createTreeWalker(appRoot,NodeFilter.SHOW_TEXT);let node;
      while(node=walker.nextNode()){
        if(node.parentElement.closest('[data-user-text],#libraryList,#collectionList,#musicTitle,#musicArtist,#musicAlbum,#miniTitle,#miniMeta,#drawerSong,#musicLyricPanel,input,textarea,script,style'))continue;
        const previous=languageText.get(node);let original=previous&&node.textContent===previous.output?previous.original:node.textContent;
        const text=original.trim(),translated=Object.hasOwn(dictionary,text)?dictionary[text]:null;const output=translated?original.replace(text,translated):original;
        languageText.set(node,{original,output});if(node.textContent!==output)node.textContent=output;
      }
      appRoot.style.setProperty('--lyric-font-scale',webSettings.fontScale);
      appRoot.querySelectorAll('button,h1,h2,h3,p,label,small,output,select').forEach(el=>{
        if(el.matches('#toolTitle,#homePage.scoring-stage .mode button,#homePage .stage-tool,.lyrics[data-style=apple] p,#musicLyricPanel button,#lyricPlayhead,#musicTitle,#musicArtist,#musicAlbum')) {
          el.style.removeProperty('font-size');
          return;
        }
        if(!fontBases.has(el))fontBases.set(el,parseFloat(getComputedStyle(el).fontSize));
        const size=fontBases.get(el)*webSettings.fontScale;const style=size+'px';if(el.style.fontSize!==style)el.style.fontSize=style;
      });
    });
  }
  const sourceNext=document.createElement('button');
  sourceNext.id='sourceNext';
  sourceNext.className='source-next';
  sourceNext.onclick=()=>perform('next');
  $('.music-volume').replaceWith(sourceNext);
  new MutationObserver(paintSettings).observe(appRoot,{childList:true,subtree:true});
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(webSettings.darkTheme==='follow_system')applyWebSettings()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)applyWebSettings()});
  async function openSource(entry){
    const key=category()+':'+entry.id;filter={type:category(),id:entry.id,name:entry.title};$('#songSearch').value='';renderLibrary();
    const record=sourceRecords[key];if(!record||webSettings.sourceAction===0)return;
    const resume=async()=>{if(await perform('play',{id:record.id,queue:visibleIds})!==null){await perform('seek',{seconds:record.position||0});sheet.close()}};
    if(webSettings.sourceAction===2)resume();else{const b=openTool('继续播放');info(b,'是否从上次位置继续播放 '+entry.title+'？');action(b,'继续播放',resume);action(b,'仅打开',()=>sheet.close())}
  }
  async function saveWebSetting(name,value){
    if(name==='notifyBackground'&&!playbackPrefs['经典通知样式']){toast('请先打开经典通知栏样式');return false}
    if(native&&await perform('webSettingSave',{name,value})===null)return false;
    webSettings={...webSettings,[name]:value};save();applyWebSettings();
    if(native&&['ignoreMediaStore','coverSource'].includes(name)){
      await perform('coverRefresh');
      for(const art of appRoot.querySelectorAll('#libraryList [data-library-artwork]'))delete art.dataset.libraryArtwork;
      await refreshLibrary();
      delete musicCover.dataset.cover;
      applyState(player);
    }
    return true;
  }
  function webField(body,title,key,choices){
    const label=document.createElement('label');label.className='tool-field';label.append(document.createTextNode(title));
    let control;
    if(Array.isArray(choices)){control=document.createElement('select');choices.forEach((item,i)=>{const [value,text]=Array.isArray(item)?item:[i,item];const option=document.createElement('option');option.value=String(value);option.textContent=text;control.append(option)});control.value=String(webSettings[key]);control.onchange=async()=>{const old=webSettings[key];const value=typeof old==='number'?Number(control.value):typeof old==='boolean'?control.value==='true':control.value;if(!await saveWebSetting(key,value))control.value=String(old)}}
    else{control=document.createElement('input');control.type=choices==='boolean'?'checkbox':choices==='color'?'color':'range';if(control.type==='checkbox'){control.checked=webSettings[key];control.onchange=async()=>{if(!await saveWebSetting(key,control.checked))control.checked=!control.checked}}
      else if(control.type==='color'){control.value=webSettings[key];control.onchange=()=>saveWebSetting(key,control.value)}
      else{control.min=key==='fontScale'?.85:.5;control.max=key==='fontScale'?1.5:2;control.step=.05;control.value=webSettings[key];const output=document.createElement('output');output.textContent=Number(control.value).toFixed(2)+'×';control.onchange=async()=>{if(await saveWebSetting(key,Number(control.value)))output.textContent=Number(control.value).toFixed(2)+'×'};label.append(output)}}
    control.setAttribute('aria-label',title);label.append(control);body.append(label);return control;
  }
  function blacklistEditor(){
    const b=openTool('黑名单');info(b,'加入文件夹后不再显示其中的歌曲；不会删除音频。');
    webSettings.blacklist.forEach(path=>action(b,'移除：'+path,async()=>{if(await saveWebSetting('blacklist',webSettings.blacklist.filter(p=>p!==path))){blacklistEditor();renderLibrary()}}));
    const folders=[...new Set(tracks.map(t=>t.folder).filter(Boolean))];folders.filter(p=>!webSettings.blacklist.includes(p)).forEach(path=>action(b,'屏蔽：'+path,async()=>{if(await saveWebSetting('blacklist',[...webSettings.blacklist,path])){blacklistEditor();renderLibrary()}}));
    const path=input(b,'添加文件夹路径');action(b,'添加',async()=>{const value=path.value.trim().replace(/\\/g,'/').replace(/\/$/,'');if(!value)return toast('请输入文件夹路径');if(await saveWebSetting('blacklist',[...new Set([...webSettings.blacklist,value])])){blacklistEditor();renderLibrary()}});
    action(b,'清空黑名单',async()=>{if(await saveWebSetting('blacklist',[])){blacklistEditor();if(native)await refreshLibrary();renderLibrary()}});
  }
  async function cacheSheet(){
    const b=openTool('清除缓存');const size=native?await perform('cacheInfo'):(await caches.keys()).length; if(!b.isConnected||sheet.dataset.title!=='清除缓存')return;
    if(native)info(b,'可清理缓存 '+(Number(size)/1024/1024).toFixed(2)+' MB');
    action(b,'确认清除缓存',async()=>{if(native){if(await perform('cacheClear')===null)return}else{for(const key of await caches.keys())if(key.startsWith('karaoke-player-'))await caches.delete(key)}toast('缓存已清理，歌曲与歌单已保留');sheet.close()});
  }
  function settingEntry(body,title){
    const fields={
      '语言':['language',['跟随系统','简体中文','繁體中文','English','日本語']],
      '界面字体大小':['fontScale','range'],'忽略音频焦点':['ignoreFocus','boolean'],
      '打开文件夹或播放列表时':['sourceAction',['仅打开','询问是否继续播放','自动继续播放']],
      '播放界面背景':['playerBackdrop',['主题背景','封面背景']],
      '底部功能栏':['bottom',[[0,'仅显示下一首'],[3,'关闭']]],
      '封面动画':['animation',[['classic','经典'],['parallax_push','视差推进'],['card_squeeze','卡片挤压'],['page_turn','翻页'],['slice_stagger','错落切片'],['dissolve_zoom','溶解缩放']]],
      '忽略系统媒体库封面':['ignoreMediaStore','boolean'],'封面下载来源':['coverSource',['Last.fm','网易云音乐']],
      '通知栏背景':['notifyBackground',[[true,'使用系统颜色'],[false,'使用黑色背景']]]
    };
    if(fields[title]){webField(body,title,...fields[title]);if(title==='封面动画')webField(body,'动画速度','animationSpeed','range');return}
    if(title==='黑名单'){action(body,title,blacklistEditor);return}
    if(title==='清除缓存'){action(body,title,cacheSheet);return}
    throw new Error('未知设置项：'+title);
  }
  function aboutPage(){
    const body=settingsPage('关于',()=>settingCategory('other'));
    info(body,'云朵音乐 · 听歌与独立 K 歌');
    info(body,'听歌核心基于 rRemix/APlayer v2.1.3.1，遵循 GPL-3.0。');
    const heading=document.createElement('h3');
    heading.textContent='K 歌模型';
    body.append(heading);
    const modelList=document.createElement('dl');
    modelList.className='about-models';
    function modelRow(purpose,name,detail){
      const term=document.createElement('dt');term.textContent=purpose;
      const description=document.createElement('dd');
      const model=document.createElement('strong');model.textContent=name;
      const timing=document.createElement('span');timing.textContent=detail;
      description.append(model,timing);modelList.append(term,description);
    }
    modelRow('人声与伴奏','Demucs v4 · htdemucs','分离原唱人声和伴奏，安卓端本地运行');
    modelRow('原唱参考音高','RMVPE',native?'进入演唱页后分析，模型不可用时使用本地音高估计':'用于音准线和跟唱评分，进入演唱页后分析');
    modelRow('生成或对齐歌词',native?'SenseVoiceSmall INT8':'Whisper Small','在演唱素材准备中生成歌词或逐字对齐');
    modelRow('录音修音','Diff-Pitcher + BigVGAN',native?'安装修音模型后，可在录音详情离线修音':'实际录音调用本机模型，开发示例使用模拟结果');
    body.append(modelList);
    if (native) {
      const install=action(body,'从文件夹安装修音模型',async()=>{
        install.disabled=true;
        try { if(await request('importCorrectionPack')) toast('Diff-Pitcher 修音模型已校验并安装'); }
        catch(error){toast(error.message);}
        finally {install.disabled=false;}
      });
    }
  }
  async function settingCategory(id){
    if(id==='navidrome')return navidromeEntry();
    const category=settingsCategories.find(c=>c[0]===id),body=settingsPage(category[1],appSettings);
    const stillHere=()=>sheet.open&&sheet.classList.contains('settings-page')&&sheet.dataset.title===category[1];
    async function nativeFields(names,options=false){

      const defaults=options?{'自动播放':2,'封面下载':0,'解码器':0,'锁屏控制':1,'扫描最小大小KB':0,'回放增益模式':0,'前置增益dB':0,'无标签默认增益dB':0}:{'断点续播':false,'淡入淡出':false,'回放增益':false,'增益峰值保护':true,'摇动切歌':false,'屏幕常亮':false,'显示文件名':false,'循环播放列表':true,'定时后播完当前歌曲':false,'经典通知样式':false,'显示歌词翻译':true};
      const values=native?await perform(options?'playbackOptions':'playbackSettings'):{...defaults,...playbackPrefs};if(!values||!stillHere())return;
      const choices={'自动播放':['插入耳机时','打开应用时','不自动播放'],'封面下载':['允许下载','仅Wi-Fi','不下载'],'解码器':['系统优先','FFmpeg优先'],'锁屏控制':['应用锁屏','系统媒体控制','关闭'],'回放增益模式':['曲目增益','专辑增益']};
      names.forEach(name=>{if(!(name in values))return;const value=values[name];
        if(typeof value==='boolean'){const field=input(body,name,'','checkbox');field.checked=value;field.onchange=()=>savePlayback(name,field.checked,false)}
        else if(choices[name]){const label=document.createElement('label');label.className='tool-field';label.textContent=name;const select=document.createElement('select');choices[name].forEach((text,index)=>{const option=document.createElement('option');option.value=index;option.textContent=text;select.append(option)});select.value=value;select.onchange=()=>savePlayback(name,Number(select.value),true);label.append(select);body.append(label)}
        else{const field=input(body,name,value,'number');field.onchange=()=>savePlayback(name,Number(field.value),true)}
      });
    }
    if(id==='common'){
      await nativeFields(['锁屏控制'],true);if(!stillHere())return;
      settingEntry(body,'语言');
    }else if(id==='play'){
      settingEntry(body,'忽略音频焦点');await nativeFields(['断点续播','淡入淡出','回放增益','增益峰值保护','循环播放列表']);if(!stillHere())return;
      settingEntry(body,'打开文件夹或播放列表时');await nativeFields(['回放增益模式','前置增益dB','无标签默认增益dB','自动播放','解码器'],true);
    }else if(id==='library'){
      libraryConfig(body);
    }else if(id==='playing'){
      settingEntry(body,'播放界面背景');settingEntry(body,'底部功能栏');
      settingEntry(body,'封面动画');settingEntry(body,'忽略系统媒体库封面');await nativeFields(['封面下载'],true);if(stillHere())settingEntry(body,'封面下载来源');
    }else if(id==='lyric'){
      const lyricsToggle=(title,command)=>action(body,title,()=>{const b=openTool(title);if(!native)return;action(b,'开启',()=>perform(command,{enabled:true}));action(b,'关闭',()=>perform(command,{enabled:false}))});
      lyricsToggle('桌面歌词','desktopLyrics');await nativeFields(['显示歌词翻译']);if(!stillHere())return;lyricsToggle('状态栏歌词','statusLyrics');action(body,'歌词来源与优先级',lyricSources);
    }else if(id==='notification'){
      await nativeFields(['经典通知样式']);if(stillHere()){settingEntry(body,'通知栏背景');if(!native)action(body,'预览通知栏',previewNotification);}
    }else if(id==='other'){
      action(body,'关于',aboutPage);settingEntry(body,'清除缓存');
    }
  }



  async function playbackOptions(){
    const data=await perform('playbackOptions');if(!data)return;
    const body=openTool('播放行为与音效选项');
    const choices={'自动播放':['插入耳机时','打开应用时','不自动播放'],'封面下载':['允许下载','仅Wi-Fi','不下载'],'解码器':['系统优先','FFmpeg优先'],'锁屏控制':['应用锁屏','系统媒体控制','关闭'],'回放增益模式':['曲目增益','专辑增益']};
    Object.entries(data).forEach(([name,value])=>{
      if(choices[name]){const label=document.createElement('label');label.className='tool-field';label.textContent=name;const select=document.createElement('select');choices[name].forEach((text,index)=>{const o=document.createElement('option');o.textContent=text;o.value=index;select.append(o)});select.value=value;select.onchange=()=>savePlayback(name,Number(select.value),true);label.append(select);body.append(label)}
      else {const field=input(body,name,value,'number');field.onchange=()=>savePlayback(name,Number(field.value),true)}
    });
  }
  async function scanMusicFolder(path){
    if(!native){
      const body=settingsPage('扫描音乐文件夹',addSongs);
      $('#toolClose').setAttribute('aria-label','返回导入音乐');
      info(body,'选择电脑上的音乐文件夹，读取其中的音频加入当前开发页曲库。');
      action(body,'选择文件夹',()=>{
        const picker=document.createElement('input');
        picker.type='file';
        picker.webkitdirectory=true;
        picker.multiple=true;
        picker.hidden=true;
        appRoot.append(picker);
        picker.onchange=async()=>{
          const files=Array.from(picker.files||[]).filter(file=>file.type.startsWith('audio/')||/\.(mp3|flac|wav|m4a|aac|ogg|opus|wma|aiff|ape)$/i.test(file.name));
          picker.remove();
          if(!files.length)return toast('此文件夹没有找到音频文件');
          await importFiles(files);
          sheet.close();
          libraryCategory='songs';
          libraryScope='all';
          filter=null;
          navigate('library');
        };
        picker.addEventListener('cancel',()=>picker.remove(),{once:true});
        picker.click();
      });
      return;
    }
    const args=path?{path}:{};
    const data=await perform('scanDirectories',args);
    if(!data)return;
    const body=settingsPage('扫描手机音乐',addSongs);
    $('#toolClose').setAttribute('aria-label','返回导入音乐');
    info(body,data.path);
    if(data.parent)action(body,'返回上一级',()=>scanMusicFolder(data.parent));
    data.folders.forEach(folder=>action(body,folder.name+' ›',()=>scanMusicFolder(folder.path)));
    const start=action(body,'扫描此文件夹',async()=>{
      start.disabled=true;
      start.textContent='正在扫描…';
      const result=await perform('scanFolder',{path:data.path});
      if(result!==null){
        sheet.close();
        libraryCategory='songs';
        libraryScope='all';
        filter=null;
        navigate('library');
        toast('扫描完成');
      }else{
        start.disabled=false;
        start.textContent='重新扫描';
      }
    });
    start.classList.add('primary');
  }
  let onlineSongsQuery=null, onlineSongsTimer, cloudSongs=[], cloudSongStarting=false;
  let downloadedCloudIds=new Set(), cloudBadgeRequest=0, cloudBadgeCheckedAt=0;
  function cloudSongBadge(id){
    if(!downloadedCloudIds.has(String(id)))return '云端';
    return playbackPrefs['显示已下载标记']===false?'':'已下载';
  }
  function paintCloudDownloadBadges(){
    for(const row of appRoot.querySelectorAll('#libraryList [data-cloud-song]')){
      const badge=row.querySelector('.cloud-song-source');
      const label=cloudSongBadge(row.dataset.navidromeId);
      if(badge&&badge.textContent!==label){
        badge.previousSibling.textContent=label?' · ':'';
        badge.textContent=label;
        badge.parentElement.title=badge.parentElement.textContent;
      }
    }
  }
  async function refreshCloudDownloadBadges(force=true){
    if(!cloudSongs.length||(!force&&Date.now()-cloudBadgeCheckedAt<8000))return;
    cloudBadgeCheckedAt=Date.now();
    const requestId=++cloudBadgeRequest;
    try{
      const {songs}=await navidromeDownloads();
      if(requestId!==cloudBadgeRequest)return;
      downloadedCloudIds=new Set(songs.map(song=>String(song.id)));
      paintCloudDownloadBadges();
    }catch{
      // 曲库加载不依赖下载列表。
    }
  }
  function showCloudSongs(){
    return (playbackPrefs['显示云端歌曲']??playbackPrefs['显示在线歌曲'])===true;
  }
  function renderOnlineSongs(){
    const footer=$('#cloudSongStatus');
    const visible=showCloudSongs()&&(native||demoNavidromeEnabled)&&
      category()==='songs'&&libraryScope==='all'&&!filter&&!editMode;
    footer.hidden=!visible;
    if(!visible){
      clearTimeout(onlineSongsTimer);
      onlineSongsQuery=null;
      cloudSongs=[];
      footer.replaceChildren();
      return;
    }
    const query=$('#songSearch').value.trim().slice(0,200);
    if(query!==onlineSongsQuery)loadOnlineSongs(query,0,true);
  }
  function refreshOnlineSongs(){
    cloudBadgeRequest++;
    downloadedCloudIds.clear();
    onlineSongsQuery=null;
    renderLibrary();
  }
  async function playCloudSong(song,songs){
    if(cloudSongStarting)return;
    cloudSongStarting=true;
    try{
      if(await playNavidrome(song,songs)!==null)returnToNavidrome=null;
    }finally{cloudSongStarting=false}
  }
  function loadOnlineSongs(query,offset,debounce=false){
    const footer=$('#cloudSongStatus');
    clearTimeout(onlineSongsTimer);
    onlineSongsQuery=query;
    cloudSongs=[];
    const status=takeElement('p','nav-status','正在加载云端歌曲…');
    status.setAttribute('role','status');
    footer.replaceChildren(status);
    const current=()=>status.parentNode===footer;
    async function load(){
      try{
        if(native){
          const account=await request('navidromeState');
          if(!current())return;
          if(!account?.address){
            status.textContent='登录 Navidrome 后可浏览云端歌曲。';
            footer.append(button('连接 Navidrome',()=>navidromeEntry({openConnected:true,backLabel:'返回曲库',back:()=>sheet.close()})));
            return;
          }
        }
        const page=await navidromeSongPage(query,offset,'',!native,true);
        if(!current())return;
        cloudSongs=native?page.songs.map(song=>({
          ...song,navidrome:true,navidromeId:song.id,id:song.sourceId
        })):page.songs;
        void refreshCloudDownloadBadges();
        footer.replaceChildren();
        if(!cloudSongs.length){
          status.textContent=query?'没有找到云端歌曲。':'暂无云端歌曲。';
          footer.append(status);
        }
        navidromePageLinks(footer,page.previousOffset,page.nextOffset,next=>{
          loadOnlineSongs(query,next);
          drawLibrary();
          const list=$('#libraryList');
          list.focus({preventScroll:true});
          list.scrollIntoView({block:'start'});
        });
        drawLibrary();
      }catch{
        if(!current())return;
        status.textContent='云端歌曲加载失败。';
        footer.append(button('重试',()=>loadOnlineSongs(query,offset)));
      }
    }
    if(debounce&&query&&native)onlineSongsTimer=setTimeout(load,250);
    else void load();
  }
  function navidromeSongPage(query,offset,genre,demo,home=false){
    if(demo){
      const search=query.toLocaleLowerCase();
      const songs=[...demoNavidromeTracks.values()].filter(song=>genre?song.genre===genre:
        [song.title,song.artist,song.album].some(value=>value.toLocaleLowerCase().includes(search)));
      return {songs};
    }
    return genre?request('navidromeGenreSongs',{genre,offset}):request('navidromeSongPage',{query,offset,home});
  }
  function playNavidrome(song,songs,offline=false){
    const ids=songs.map(track=>track.downloadKey||track.navidromeId||track.id);
    return native?perform('navidromePlay',{id:song.downloadKey||song.navidromeId||song.id,ids,offline})
      :perform('play',{id:song.id,queue:ids});
  }
  function navidromeSongRow(song,playSong){
    const row=takeElement('article','library-song');
    row.dataset.songId=String(song.downloadKey||song.id);
    row.dataset.userText='';
    row.append(librarySongHead(song,playSong,true));
    return row;
  }
  function navidromePageLinks(container,previous,next,load){
    if(previous==null&&next==null)return;
    const bar=takeElement('div','nav-pages');
    if(previous!=null)bar.append(button('上一页',()=>load(previous)));
    if(next!=null)bar.append(button('下一页',()=>load(next)));
    container.append(bar);
  }
  const navCategories=['专辑','歌手','流派','全部'];
  const demoDownloadCache='navidrome-preview-v1';
  const demoAudioPath=song=>'/navidrome-preview/'+encodeURIComponent(song.id);
  async function demoNavidromeAudio(song){
    let cache;
    try{
      cache=await caches.open(demoDownloadCache);
      const cached=await cache.match(demoAudioPath(song));
      if(cached)return cached.blob();
    }catch{cache=null}
    const blob=previewAudioBlob(song.previewPitch,song.duration);
    if(navPrefs.download){
      if(cache)await cache.put(demoAudioPath(song),new Response(blob,{headers:{'Content-Length':String(blob.size)}}))
        .then(()=>refreshCloudDownloadBadges()).catch(()=>toast('歌曲保存失败'));
      else toast('浏览器未允许保存歌曲');
    }
    return blob;
  }
  async function navidromeDownloads(summary=false){
    if(native)return request('navidromeDownloads',{summary});
    const cache=await caches.open(demoDownloadCache);
    const songs=[];
    let bytes=0;
    for(const song of demoNavidromeTracks.values()){
      const response=await cache.match(demoAudioPath(song));
      if(!response)continue;
      songs.push(song);
      bytes+=Number(response.headers.get('Content-Length'))||(await response.blob()).size;
    }
    return {songs,bytes,count:songs.length};
  }
  function downloadSize(bytes){
    return bytes<1048576?Math.ceil(bytes/1024)+' KB':(bytes/1048576).toFixed(1)+' MB';
  }
  function navidromeOptions(panel,current,back){
    const test=action(panel,'测试连接',async()=>{
      test.disabled=true;
      result.textContent='正在检测…';
      result.classList.remove('nav-account-feedback');
      try{
        if(native)await request('navidromePing');
        result.textContent=native?'连接正常':'本机曲库可用';
      }catch(error){
        result.textContent=error.message||'连接失败，请检查网络';
        result.classList.add('nav-account-feedback');
      }finally{test.disabled=false}
    });
    test.classList.add('nav-test');
    const result=takeElement('span','nav-test-result');
    result.setAttribute('role','status');
    test.append(result);
    panel.append(takeElement('h3','nav-section-title','播放与下载'));
    const stream=takeElement('section','nav-options');
    panel.append(stream);
    const download=input(stream,'边播边下载','','checkbox');
    download.setAttribute('role','switch');
    download.className='nav-download-toggle';
    download.checked=native?current.download!==false:navPrefs.download;
    download.onchange=async()=>{
      download.disabled=true;
      try{
        if(native){
          if(await perform('navidromeDownloadSetting',{enabled:download.checked})===null)download.checked=!download.checked;
        }else{
          navPrefs.download=download.checked;
          save();
        }
      }finally{download.disabled=false}
    };
    const downloads=action(stream,'已下载',()=>navidromeLibrary(back));
    downloads.classList.add('nav-downloads');
    const summary=takeElement('span','','查看');
    downloads.append(summary);
    navidromeDownloads(true).then(({count,bytes})=>{
      summary.textContent=count+' 首'+(bytes?' · '+downloadSize(bytes):'');
    }).catch(()=>{summary.textContent='重新读取'});
  }
  async function navidromeEntry({openConnected=false,back=appSettings,backLabel='返回设置',manage=false}={}){
    const body=settingsPage('Navidrome 设置',back,backLabel);
    sheet.scrollTop=0;
    const panel=takeElement('div','nav-account');
    body.append(panel);
    const status=takeElement('p','nav-account-status','正在读取登录状态…');
    status.setAttribute('role','status');
    panel.append(status);
    const isCurrent=()=>panel.isConnected&&sheet.open;
    const demoAccount={user:'本机用户',address:'本机曲库'};
    let current=demoNavidromeConnected?demoAccount:null;
    if(native){
      try{
        current=await request('navidromeState');
      }catch(error){
        if(!isCurrent())return;
        status.textContent=error.message||'无法读取登录状态';
        action(panel,'重新读取',()=>navidromeEntry({openConnected,back,backLabel,manage}));
        return;
      }
    }
    if(!isCurrent())return;
    if(current?.address){
      if(openConnected)return navidromeLibrary();
      status.textContent='已登录';
      status.classList.add('nav-account-signed-in');
      status.prepend(uiIcon('server'));
      const details=takeElement('dl','nav-account-details');
      const fields=[['账号',current.user],['服务器',current.address]];
      for(const [label,value] of fields){
        details.append(takeElement('dt','',label),takeElement('dd','',value));
      }
      panel.append(details);
      navidromeOptions(panel,current,()=>navidromeEntry({manage,back,backLabel}));
      if(!manage)action(panel,'打开曲库',()=>navidromeLibrary()).classList.add('primary');
      const signOut=action(panel,'退出登录',async()=>{
        signOut.disabled=true;
        try{
          if(native){
            if(await perform('navidromeDisconnect')===null)return;
          }else{
            demoNavidromeConnected=false;
            if(demoNavidromeTracks.has(activeId))await perform('stopPlayback');
          }
          refreshOnlineSongs();
          returnToNavidrome=null;
          if(isCurrent())await navidromeEntry(manage?{
            back:()=>sheet.close(),backLabel:'返回本地曲库'
          }:{back,backLabel});
        }finally{signOut.disabled=false}
      });
      signOut.classList.add('nav-sign-out');
      return;
    }

    sheet.dataset.title=$('#toolTitle').textContent='登录 Navidrome';
    status.textContent='未登录';
    const form=document.createElement('form');
    panel.append(form);
    const address=input(form,'服务器地址','','url');
    address.placeholder='http://路由器地址:4533';
    const user=input(form,'账号');
    user.autocomplete='username';
    const password=input(form,'密码','','password');
    password.autocomplete='current-password';
    address.required=user.required=password.required=true;
    const login=button('登录');
    login.className='tool-action primary';
    login.type='submit';
    const feedback=takeElement('p','nav-account-feedback');
    feedback.setAttribute('role','alert');
    feedback.hidden=true;
    form.append(feedback,login);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!native||login.disabled)return;
      login.disabled=true;
      login.textContent='正在登录…';
      feedback.hidden=true;
      try{
        await request('navidromeConnect',{
          address:address.value.trim(),user:user.value.trim(),password:password.value
        });
        password.value='';
        refreshOnlineSongs();
        if(isCurrent())navidromeLibrary();
      }catch(error){
        feedback.textContent=error.message||'登录失败，请检查连接信息';
        feedback.hidden=false;
      }finally{
        login.disabled=false;
        login.textContent='登录';
      }
    };
    if(!native){
      login.disabled=true;
      info(panel,'请在安卓版登录自己的服务器。');
      if(demoNavidromeEnabled){
        action(panel,'打开本机曲库',()=>{
          demoNavidromeConnected=true;
          return navidromeLibrary();
        }).classList.add('nav-preview-login');
      }
    }
  }

  // 保留当前曲库视图，播放器返回时恢复搜索、分页和滚动位置。
  let returnToNavidrome;
  function leaveMusicPlayer(){
    const resume=returnToNavidrome;
    returnToNavidrome=null;
    navigate('library');
    if(resume)resume();
  }
  $('#musicBack').onclick=leaveMusicPlayer;

  function navidromeCover(item){
    const art=takeElement('span','nav-art');
    art.setAttribute('aria-hidden','true');
    cover(art,item);
    return art;
  }
  function navidromeCaption(title,subtitle){
    const caption=takeElement('span','nav-caption');
    caption.dataset.userText='';
    caption.append(takeElement('strong','',title),takeElement('small','',subtitle));
    return caption;
  }
  function navidromeHeading(title){
    const heading=takeElement('div','nav-heading');
    heading.append(takeElement('h3','',title));
    return heading;
  }
  function navidromeRetry(container,message,retry){
    container.replaceChildren(takeElement('p','nav-status',message),button('重新加载',retry));
  }
  function navidromeLibrary(downloadsBack=null){
    const demo=demoNavidromeConnected;
    const home=takeElement('div','nav-browser');
    const searchBar=takeElement('div','search-box nav-search');
    const search=document.createElement('input');
    search.type='search';
    search.placeholder='搜索歌曲或歌手';
    search.setAttribute('aria-label',search.placeholder);
    search.enterKeyHint='search';
    const clear=button('',()=>{
      search.value='';
      updateSearch();
      search.focus();
    });
    clear.setAttribute('aria-label','清空搜索');
    clear.append(uiIcon('close'));
    clear.hidden=true;
    searchBar.append(uiIcon('search'),search,clear);
    search.maxLength=200;
    const tabs=takeElement('div','library-tabs');
    tabs.setAttribute('role','tablist');
    tabs.setAttribute('aria-label','曲库分类');
    const panels=takeElement('div','nav-content');
    const results=takeElement('section','nav-songs');
    results.hidden=true;
    home.append(searchBar,tabs,panels,results);
    const categories=[loadAlbums,loadArtists,loadGenres,loadSongs].map((load,index)=>({
      label:navCategories[index],load
    }));
    let selected;
    let layout=collectionView;
    let timer;
    let homePosition=0;
    let activeView;
    let starting=false;

    function show(view,title,back,scroll=0){
      activeView=view;
      const body=settingsPage(title,back,view===home?'返回本地曲库':'返回上一级');
      sheet.classList.add('nav-library');
      body.append(view);
      if(view===home&&search.value.trim()&&!results.childElementCount)updateSearch(true);
      const manage=button('',()=>{
        const restore=rememberView();
        navidromeEntry({manage:true,back:restore,backLabel:'返回 Navidrome 曲库'});
      });
      manage.className='nav-manage';
      manage.setAttribute('aria-label','Navidrome 设置');
      manage.append(uiIcon('settings'));
      if(!downloadsBack)$('#toolTitle').after(manage);
      syncCollectionLayouts(view);
      sheet.scrollTop=scroll;
      markCurrent();
      function rememberView(){
        const position=sheet.scrollTop;
        return ()=>show(view,title,back,position);
      }
      view.restore=rememberView;
    }
    function markCurrent(){
      const id=demo?activeId:downloadsBack?player.song?.path:player.song?.navidromeId;
      for(const row of activeView.querySelectorAll('.library-song')){
        const current=row.dataset.songId===String(id);
        row.classList.toggle('is-current',current);
        row.firstElementChild.setAttribute('aria-current',String(current));
      }
    }
    async function playSong(song,queue){
      if(starting)return;
      starting=true;
      const view=activeView;
      const restore=view.restore();
      try{
        const ok=await playNavidrome(song,queue,!!downloadsBack);
        if(ok===null||!view.isConnected||!sheet.open)return;
        returnToNavidrome=restore;
        sheet.close();
        navigate('music');
      }finally{starting=false}
    }
    function songRows(container,items,title){
      const heading=navidromeHeading(title);
      const label=items.length+' 首';
      heading.append(takeElement('span','nav-count',label));
      const play=button(title==='本页歌曲'?'播放本页':'播放全部',()=>playSong(items[0],items));
      play.className='nav-play';
      play.prepend(uiIcon('play'));
      heading.append(play);
      container.replaceChildren(heading);
      container.append(...items.map(song=>navidromeSongRow(song,()=>playSong(song,items))));
      markCurrent();
    }
    async function loadSongs(container,query='',offset=0,genre=''){
      const status=takeElement('p','nav-status','正在加载歌曲…');
      container.replaceChildren(status);
      const page=demo?navidromeSongPage(query,offset,genre,true)
        :await navidromeSongPage(query,offset,genre,false).catch(()=>null);
      if(status.parentNode!==container)return;
      if(!page)return navidromeRetry(container,'歌曲加载失败',()=>loadSongs(container,query,offset,genre));
      if(!page.songs.length){
        status.textContent=query?'没有找到歌曲，换个关键词试试。':'曲库里还没有歌曲。';
      }else{
        const title=page.nextOffset!=null||offset?'本页歌曲':query?'搜索结果':genre?'流派歌曲':'全部歌曲';
        songRows(container,page.songs,title);
      }
      navidromePageLinks(container,page.previousOffset,page.nextOffset,next=>{
        loadSongs(container,query,next,genre);
        sheet.scrollTop=0;
      });
    }
    function updateSearch(immediate=false){
      clearTimeout(timer);
      const query=search.value.trim();
      if(!panels.hidden&&query)homePosition=sheet.scrollTop;
      clear.hidden=!search.value;
      tabs.hidden=panels.hidden=!!query;
      results.hidden=!query;
      results.replaceChildren();
      sheet.scrollTop=query?0:homePosition;
      if(!query)return;
      if(immediate||demo)loadSongs(results,query);
      else timer=setTimeout(()=>{
        if(sheet.open&&home.isConnected)loadSongs(results,query);
      },250);
    }
    search.oninput=event=>{if(!event.isComposing)updateSearch()};
    search.onkeydown=event=>{
      if(event.key==='Enter'&&!event.isComposing){
        event.preventDefault();
        updateSearch(true);
        search.blur();
      }
    };

    async function openAlbum(album){
      const view=takeElement('div','nav-browser');
      const header=takeElement('div','nav-detail');
      header.append(navidromeCover(album),navidromeCaption(album.name,album.artist));
      const list=takeElement('section','nav-songs');
      view.append(header,list);
      show(view,'专辑',activeView.restore());
      async function load(){
        list.textContent='正在加载歌曲…';
        const detail=demo?album:await perform('navidromeAlbum',{id:album.id});
        if(!detail)return navidromeRetry(list,'专辑加载失败',load);
        if(!detail.songs.length){list.textContent='这张专辑还没有歌曲。';return}
        const items=detail.songs;
        function showPage(offset){
          songRows(list,items.slice(offset,offset+500),items.length>500?'本页歌曲':'专辑歌曲');
          navidromePageLinks(list,offset?offset-500:null,offset+500<items.length?offset+500:null,showPage);
          if(view.isConnected)sheet.scrollTop=0;
        }
        showPage(0);
      }
      await load();
    }
    function syncCollectionLayouts(view){
      for(const toolbar of view.querySelectorAll('.collection-toolbar')){
        const grid=toolbar.querySelector('[data-layout="grid"]');
        const list=toolbar.querySelector('[data-layout="list"]');
        applyCollectionLayout(toolbar.nextElementSibling,{grid,list},layout);
      }
    }
    function renderCollection(container,items,emptyMessage){
      container.replaceChildren();
      if(!items.length){info(container,emptyMessage);return}
      const toolbar=takeElement('div','collection-toolbar');
      const count=takeElement('span','nav-collection-count',items.length+' 项');
      const viewSwitch=takeElement('div','view-switch');
      const list=takeElement('div','collection-list');
      const controls={};
      for(const [mode,label] of [['grid','网格视图'],['list','列表视图']]){
        const control=button('',()=>{
          layout=mode;
          applyCollectionLayout(list,controls,layout);
        });
        control.setAttribute('aria-label',label);
        control.dataset.layout=mode;
        control.append(uiIcon(mode));
        controls[mode]=control;
        viewSwitch.append(control);
      }
      toolbar.append(count,viewSwitch);
      applyCollectionLayout(list,controls,layout);
      list.append(...items);
      container.append(toolbar,list);
    }
    function renderAlbums(container,albums){
      renderCollection(container,albums.map(album=>libraryCollectionTile({
        title:album.name,art:album,artist:album.artist||'未知歌手',remote:true,
        count:album.songCount>=0?album.songCount+' 首':''
      },()=>openAlbum(album))),'没有专辑');
    }
    function categoryPages(container,page,load){
      navidromePageLinks(container,page.previousOffset,page.nextOffset,offset=>{
        sheet.scrollTop=0;
        load(container,offset);
      });
    }
    async function loadAlbums(container,offset=0){
      container.replaceChildren(takeElement('p','nav-status','正在加载专辑…'));
      const page=demo?{albums:demoNavidromeAlbums}:await perform('navidromeAlbums',{offset});
      if(!page)return navidromeRetry(container,'专辑加载失败',()=>loadAlbums(container,offset));
      renderAlbums(container,page.albums);
      categoryPages(container,page,loadAlbums);
    }
    async function loadArtists(container,offset=0){
      container.replaceChildren(takeElement('p','nav-status','正在加载歌手…'));
      const page=demo?{artists:demoNavidromeAlbums.map(album=>({
        id:album.id,name:album.artist,albumCount:1,sleeve:album.sleeve
      }))}:await perform('navidromeArtists',{offset});
      if(!page)return navidromeRetry(container,'歌手加载失败',()=>loadArtists(container,offset));
      renderCollection(container,page.artists.map(artist=>libraryCollectionTile({
        title:artist.name,art:artist,count:artist.albumCount+' 张专辑',remote:true
      },()=>openArtist(artist))),'没有歌手');
      categoryPages(container,page,loadArtists);
    }
    async function openArtist(artist){
      const view=takeElement('div','nav-browser');
      show(view,artist.name,activeView.restore());
      async function load(){
        view.replaceChildren(takeElement('p','nav-status','正在加载专辑…'));
        const albums=demo?demoNavidromeAlbums.filter(album=>album.id===artist.id)
          :await perform('navidromeArtist',{id:artist.id});
        if(!albums)return navidromeRetry(view,'专辑加载失败',load);
        renderAlbums(view,albums);
      }
      await load();
    }
    async function loadGenres(container){
      container.replaceChildren(takeElement('p','nav-status','正在加载流派…'));
      const counts=new Map();
      if(demo)for(const song of demoNavidromeTracks.values()){
        counts.set(song.genre,(counts.get(song.genre)||0)+1);
      }
      const genres=demo?[...counts].map(([name,songCount])=>({name,songCount}))
        :await perform('navidromeGenres');
      if(!genres)return navidromeRetry(container,'流派加载失败',()=>loadGenres(container));
      const available=genres.filter(genre=>genre.name&&genre.songCount>0);
      renderCollection(container,available.map(genre=>libraryCollectionTile({
        title:genre.name,count:genre.songCount+' 首',remote:true
      },()=>openGenre(genre))),'没有流派');
    }
    function openGenre(genre){
      const view=takeElement('div','nav-browser');
      show(view,genre.name,activeView.restore());
      return loadSongs(view,'',0,genre.name);
    }
    function selectCategory(category){
      if(selected===category)return;
      if(selected)selected.position=sheet.scrollTop;
      selected=category;
      for(const entry of categories){
        const active=entry===category;
        entry.tab.setAttribute('aria-selected',String(active));
        entry.tab.tabIndex=active?0:-1;
        entry.panel.hidden=!active;
      }
      if(!category.panel.childElementCount)void category.load(category.panel);
      syncCollectionLayouts(category.panel);
      sheet.scrollTop=category.position||0;
    }
    for(const category of categories){
      category.tab=button(category.label,()=>selectCategory(category));
      category.tab.id='nav-tab-'+categories.indexOf(category);
      category.tab.setAttribute('role','tab');
      category.panel=takeElement('section','nav-category');
      category.panel.id=category.tab.id+'-panel';
      category.tab.setAttribute('aria-controls',category.panel.id);
      category.panel.setAttribute('role','tabpanel');
      category.panel.setAttribute('aria-labelledby',category.tab.id);
      category.panel.hidden=true;
      tabs.append(category.tab);
      panels.append(category.panel);
    }
    tabs.onkeydown=event=>{
      const keys={ArrowLeft:-1,ArrowRight:1,Home:-categories.length,End:categories.length};
      if(!Object.hasOwn(keys,event.key))return;
      event.preventDefault();
      const index=Math.max(0,Math.min(categories.length-1,categories.indexOf(selected)+keys[event.key]));
      selectCategory(categories[index]);
      categories[index].tab.focus();
    };
    if(downloadsBack){
      const view=takeElement('div','nav-browser');
      sheet.scrollTop=0;
      show(view,'已下载',downloadsBack);
      async function readDownloads(){
        view.replaceChildren(takeElement('p','nav-status','正在读取下载…'));
        let data;
        try{data=await navidromeDownloads()}
        catch{return navidromeRetry(view,'无法读取已下载歌曲',readDownloads)}
        if(!view.isConnected)return;
        const {songs,bytes,lowSpace}=data;
        const list=takeElement('section','nav-songs');
        view.replaceChildren(list);
        if(lowSpace)view.prepend(takeElement('p','nav-status','手机空间不足，已暂停新下载。'));
        if(!songs.length){
          list.append(takeElement('p','nav-status',bytes?'歌曲尚未下载完整，继续播放可补齐。':'暂无下载。开启边播边下载后，完整保存的歌曲会显示在这里。'));
        }else{
          function page(offset){
            songRows(list,songs.slice(offset,offset+500),songs.length>500?'本页歌曲':'离线歌曲');
            navidromePageLinks(list,offset?offset-500:null,offset+500<songs.length?offset+500:null,next=>{
              page(next);
              sheet.scrollTop=0;
            });
          }
          page(0);
        }
        if(!bytes)return;
        const clearBar=takeElement('div','nav-pages');
        const clear=button('清空下载 · '+downloadSize(bytes),()=>{
          const cancel=button('取消',()=>clearBar.replaceChildren(clear));
          const confirm=button('确认清空本机下载',async()=>{
            confirm.disabled=cancel.disabled=true;
            try{
              if(native)await request('navidromeClearDownloads');
              else await caches.delete(demoDownloadCache);
              cloudBadgeRequest++;
              downloadedCloudIds.clear();
              paintCloudDownloadBadges();
              await readDownloads();
            }catch{
              toast('清空失败，请重试');
              clearBar.replaceChildren(clear);
            }
          });
          clearBar.replaceChildren(cancel,confirm);
        });
        clearBar.append(clear);
        view.append(clearBar);
      }
      void readDownloads();
      return;
    }
    show(home,'Navidrome 曲库',()=>sheet.close());
    selectCategory(categories[0]);
  }

  function pickFiles(accept,callback,multiple=false){if(native){perform('importText').then(text=>{if(text!==null)Promise.resolve(callback([{name:accept.includes('lrc')?'歌词.lrc':'导入歌单.m3u',text:async()=>text}])).catch(e=>toast(e.message))});return}const picker=document.createElement('input');picker.type='file';picker.accept=accept;picker.multiple=multiple;picker.hidden=true;appRoot.append(picker);picker.onchange=()=>{Promise.resolve(callback(Array.from(picker.files||[]))).catch(e=>toast(e.message)).finally(()=>picker.remove())};picker.addEventListener('cancel',()=>picker.remove(),{once:true});picker.click();}
  async function importFiles(files) {
    const {fileTags}=await import('./song-file-tags.js');
    for (const file of files) {
      const id=String(Date.now())+'-'+(++serial);
      const song={id,title:file.name.replace(/\.[^.]+$/,''),artist:'未知歌手',album:'本地导入',genre:'未知流派',
        ...await fileTags(file),duration:0,path:file.name,folder:file.webkitRelativePath?.split('/').slice(0,-1).join('/')||'本地导入',
        modified:file.lastModified/1000,url:URL.createObjectURL(file)};
      browserFiles.set(id,file);
      tracks.push(song);
      await persistFile(song,file);
    }
    renderLibrary();toast('已导入 '+files.length+' 首音频');
  }
  async function importPlaylist(files){if(!files.length)return;const text=await files[0].text();let paths;try{const obj=JSON.parse(text);paths=obj.songs||obj}catch{paths=text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#'))}if(!Array.isArray(paths))throw new Error('歌单格式无效');const matched=tracks.filter(t=>paths.some(p=>p===t.id||p===t.path||String(p).split(/[\\/]/).pop()===t.path?.split(/[\\/]/).pop())).map(t=>t.id);if(!matched.length)return toast('歌单歌曲尚未扫描到曲库');const result=await perform('playlistCreate',{name:files[0].name.replace(/\.[^.]+$/,'')});if(result!==null){const list=listRows.find(l=>l.name===files[0].name.replace(/\.[^.]+$/,''));await perform('playlistSave',{...list,songs:matched});toast('已导入 '+matched.length+' 首歌单曲目')}}
  function parseSongLyrics(text){
    return text.split(/\r?\n/).flatMap(line=>{
      const matches=[...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const content=line.replace(/\[[^\]]*\]/g,'').trim();
      return matches.map(match=>({time:Number(match[1])*60+Number(match[2]),text:content}));
    }).sort((a,b)=>a.time-b.time);
  }
  async function importLyrics(files){
    if(!files.length)return;
    const text=await files[0].text();
    const id=player.song?.sourceSongId||activeId;
    const edits=songInformation(id);
    if(native){
      if(await perform('lyricsImport',{text})!==null&&edits.lyric){
        delete edits.lyric;
        localStorage.setItem('karaoke-song-info:'+id,JSON.stringify(edits));
        const current=tracks.find(song=>song.id===id);
        if(current)delete current.lyric;
      }
      return;
    }
    player.lyric=parseSongLyrics(text);
    if(edits.lyric)localStorage.setItem('karaoke-song-info:'+id,JSON.stringify({...edits,lyric:player.lyric}));
    fileAudio._lyric=player.lyric;
    const current=tracks.find(song=>song.id===id);
    if(current){
      current.lyric=player.lyric;
      await persistFile(current,browserFiles.get(id));
    }
    renderLyrics(player.lyric,fileAudio.currentTime);
    toast('歌词已载入');
  }
  function download(name,text){if(native){perform('exportText',{name,text});return}const a=document.createElement('a');const url=URL.createObjectURL(text instanceof Blob?text:new Blob([text],{type:'text/plain;charset=utf-8'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000)}

  async function browserRequest(action,args){
    const current=track(activeId);
    switch(action){
      case 'library':applyLibrary({songs:tracks,playlists:listRows,history:browserHistories});return true;
      case 'karaokeTrack':{const song=track(activeId),position=fileAudio.currentTime,wasPlaying=!fileAudio.paused,url=args.track==='original'?song?.url:fileAudio._karaokeBackingUrl||song?.accompaniment?.url;if(!url)throw Error('音轨不可用');fileAudio._sourceSongId=song.id;fileAudio._karaokeTrack=args.track;applyTrackVolumes();fileAudio.src=url;fileAudio.addEventListener('loadedmetadata',()=>{fileAudio.currentTime=Math.min(position,fileAudio.duration||position);if(wasPlaying)fileAudio.play().catch(e=>toast(e.message));browserState()},{once:true});return true;}
      case 'separationPlay':
      case 'play': {
        const song=track(args.id);
        const accompaniment=action==='separationPlay';
        let url=accompaniment?song?.accompaniment?.url:song?.url;
        const previousDemoUrl=demoNavidromeAudioUrl;
        if(song?.navidromeDemo){
          url=URL.createObjectURL(await demoNavidromeAudio(song));
        }
        if(!url)throw Error('请先导入本机音频');
        setGuideSource(accompaniment?song.accompaniment?.vocalsUrl:null);
        activeId=song.id;
        queue=(args.queue||(accompaniment?[song.id]:tracks.map(track=>track.id))).map(findPlayerTrack).filter(Boolean);
        fileAudio._lyric=song.lyric||[];
        lyricOffset=song.lyricOffset||0;
        fileAudio._sourceSongId=accompaniment?song.id:null;
        fileAudio._karaokeBackingUrl=accompaniment?url:null;
        fileAudio._karaokeTrack=accompaniment?'accompaniment':'original';
        applyTrackVolumes();
        fileAudio.src=url;
        demoNavidromeAudioUrl=song.navidromeDemo?url:'';
        if(previousDemoUrl)URL.revokeObjectURL(previousDemoUrl);
        if(playingWork&&song!==playingWork){
          URL.revokeObjectURL(playingWork.url);
          playingWork=undefined;
        }
        await fileAudio.play();
        if(!song.recordingId&&!song.navidromeDemo){
          browserHistories=browserHistories.filter(item=>item.id!==song.id);
          browserHistories.unshift({id:song.id,at:Date.now(),count:1});
        }
        if('mediaSession' in navigator)navigator.mediaSession.metadata=new MediaMetadata({title:song.title,artist:song.artist,album:song.album});
        if(!song.navidromeDemo)save();
        return true;
      }
      case 'toggle':if(!fileAudio.src)throw Error('请先选择一首导入歌曲');if(fileAudio.paused)await fileAudio.play();else fileAudio.pause();return true;
      case 'pause':fileAudio.pause();return true;
      case 'stopPlayback':{
        fileAudio.pause();
        fileAudio.removeAttribute('src');
        if(demoNavidromeAudioUrl)URL.revokeObjectURL(demoNavidromeAudioUrl);
        demoNavidromeAudioUrl='';
        if (playingWork) URL.revokeObjectURL(playingWork.url);
        playingWork = undefined;
        fileAudio.load();
        fileAudio._lyric=[];
        fileAudio._sourceSongId=null;
        fileAudio._karaokeBackingUrl=null;
        fileAudio._karaokeTrack=null;
        activeId='';
        queue=[];
        lyricOffset=0;
        setGuideSource('');
        if('mediaSession' in navigator)navigator.mediaSession.metadata=null;
        browserState();
        return true;
      }
      case 'seek':fileAudio.currentTime=Math.max(0,Math.min(fileAudio.duration||0,args.seconds));return true;
      case 'next':case 'previous':{if(!queue.length)throw Error('队列为空');let index=queue.findIndex(t=>t.id===activeId);index=browserMode===1?Math.floor(Math.random()*queue.length):(index+(action==='next'?1:-1)+queue.length)%queue.length;return browserRequest(fileAudio._sourceSongId?'separationPlay':'play',{id:queue[index].id,queue:queue.map(t=>t.id)});}
      case 'mode':browserMode=(browserMode+1)%3;browserState();save();return true;
      case 'queue':return queue;
      case 'enqueue':{const s=track(args.id);if(!s)throw Error('歌曲不存在');if(args.next&&s.id!==activeId){
        queue=queue.filter(t=>t.id!==s.id);
        queue.splice(queue.findIndex(t=>t.id===activeId)+1,0,s);
      }else if(!queue.some(t=>t.id===s.id))queue.push(s);save();toast('已加入队列');return true;}
      case 'queueSave':queue=args.songs.map(id=>tracks.find(t=>t.id===id)).filter(Boolean);return true;
      case 'queueRemove':queue=queue.filter(t=>t.id!==args.id);save();return true;
      case 'favorite': {
        const list = listRows.find(list=>list.id==='1');
        list.songs = list.songs.includes(args.id)
          ? list.songs.filter(id=>id!==args.id) : [...list.songs,args.id];
        save();
        browserState();
        renderLibrary();
        return true;
      }
      case 'playlistCreate':if(listRows.some(l=>l.name===args.name))throw Error('已存在同名歌单');listRows.push({id:String(Date.now()),name:args.name,songs:args.songs||[]});save();renderLibrary();return true;
      case 'playlistSave':{const at=listRows.findIndex(l=>l.id===args.id);if(at<0)throw Error('歌单不存在');listRows[at]={...listRows[at],...args};save();renderLibrary();return true;}
      case 'playlistDelete':listRows=listRows.filter(l=>l.id!==args.id);save();renderLibrary();return true;
      case 'clearHistory':browserHistories=[];save();renderLibrary();return true;
      case 'speed':fileAudio.playbackRate=args.value;browserSpeed=args.value;save();return true;
      case 'volume':masterVolume=args.value;applyTrackVolumes();return true;
      case 'sleep':clearTimeout(sleepTimer);if(args.minutes)sleepTimer=setTimeout(()=>fileAudio.pause(),args.minutes*60000);toast(args.minutes?'将在 '+args.minutes+' 分钟后暂停':'已取消定时');return true;
      case 'tagSave':Object.assign(current?.id===args.id?current:tracks.find(t=>t.id===args.id),args);await persistFile(tracks.find(t=>t.id===args.id),browserFiles.get(args.id));renderLibrary();browserState();return true;
      case 'eq':{await initBrowserEq();return {min:-1200,max:1200,enabled:true,values:browserEq.map(f=>({hz:f.frequency.value*1000,level:f.gain.value*100}))};}
      case 'eqSave':await initBrowserEq();browserEq.forEach((f,i)=>f.gain.value=args.enabled?(i===args.band?args.level/100:f.gain.value):0);return true;
      default:throw Error('此功能需要安卓开发版，浏览器不能调用手机系统服务');
    }
  }
  async function initBrowserEq(){if(audioContext)return audioContext.resume();audioContext=new AudioContext();const source=audioContext.createMediaElementSource(fileAudio);browserEq=[60,230,910,3600,14000].map(hz=>{const f=audioContext.createBiquadFilter();f.type='peaking';f.frequency.value=hz;f.Q.value=1;return f});source.connect(browserEq[0]);browserEq.forEach((f,i)=>f.connect(browserEq[i+1]||audioContext.destination));await audioContext.resume()}

  function database(){
    return new Promise((resolve,reject)=>{const r=indexedDB.open('karaoke-music-files',1);r.onupgradeneeded=()=>r.result.createObjectStore('audio',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  }
  async function persistFile(meta,file){
    if(!file)return;
    try{const db=await database();await new Promise((resolve,reject)=>{const tx=db.transaction('audio','readwrite');const clean={...meta};delete clean.url;tx.objectStore('audio').put({id:meta.id,meta:clean,file});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});db.close()}catch{toast('音频已导入，但浏览器未允许持久保存')}
  }
  async function restoreFiles(){
    try{const db=await database();const rows=await new Promise((resolve,reject)=>{const r=db.transaction('audio').objectStore('audio').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();rows.forEach(row=>{browserFiles.set(row.id,row.file);tracks.push({...row.meta,...songInformation(row.id),url:URL.createObjectURL(row.file)})})}catch{}
    try{
      const response=await fetch('/dev-local/songs.json');
      if(response.ok){
        const songs=await response.json();
        const stemUrls=new Set(songs.flatMap(song=>
          [song.accompaniment,...Object.values(song.accompanimentByModel || {})]
            .flatMap(stem=>[stem?.url,stem?.vocalsUrl]).filter(Boolean)
        ));
        const librarySongs = songs.filter(song=>!stemUrls.has(song.url) && !tracks.some(t=>t.id===song.id));
        librarySongs.forEach(song=>{
          try{const saved=JSON.parse(localStorage.getItem('karaoke-lyrics:'+song.id));if(Array.isArray(saved))song.lyric=saved}catch{}
          tracks.push(Object.assign(song,songInformation(song.id)));
        });
        addRecordingExamples(librarySongs);
        refreshDevAccompaniment();
      }
    }catch{}
    browserSpeed=saved.speed||1;
    browserMode=saved.mode||0;
    fileAudio.playbackRate=browserSpeed;
    // 曲库加载完成时，用户可能已经开始试听示例歌曲。
    if(!demoNavidromeTracks.has(activeId)){
      queue=(saved.queue||[]).map(id=>tracks.find(song=>song.id===id)).filter(Boolean);
      const current=tracks.find(song=>song.id===saved.current);
      if(current){
        activeId=current.id;
        fileAudio._lyric=current.lyric||[];
        lyricOffset=current.lyricOffset||0;
        fileAudio.src=current.url;
        fileAudio.addEventListener('loadedmetadata',()=>{
          fileAudio.currentTime=Math.min(saved.position||0,fileAudio.duration||0);
          browserState();
        },{once:true});
      }
    }
    renderLibrary()
  }
  const previewBeatSeconds = .5;
  function previewAudioBlob(index, seconds){
    const rate=16000, frames=rate*seconds;
    const buffer=new ArrayBuffer(44+frames*2);
    const header=new DataView(buffer);
    function label(offset, value){
      for(let i=0;i<value.length;i++)header.setUint8(offset+i,value.charCodeAt(i));
    }
    label(0,'RIFF');header.setUint32(4,buffer.byteLength-8,true);label(8,'WAVE');
    label(12,'fmt ');header.setUint32(16,16,true);header.setUint16(20,1,true);
    header.setUint16(22,1,true);header.setUint32(24,rate,true);header.setUint32(28,rate*2,true);
    header.setUint16(32,2,true);header.setUint16(34,16,true);label(36,'data');header.setUint32(40,frames*2,true);
    const notes=[0,4,7,12,9,7,4,2];
    const beatFrames=rate*previewBeatSeconds;
    for(let frame=0;frame<frames;frame++){
      const beat=Math.floor(frame/beatFrames), t=(frame%beatFrames)/rate;
      const pitch=220*2**((index+notes[beat%notes.length])/12);
      const envelope=Math.min(1,t*80,(previewBeatSeconds-t)*40)*Math.exp(-4*t);
      header.setInt16(44+frame*2,6000*envelope*Math.sin(2*Math.PI*pitch*t),true);
    }
    return new Blob([buffer],{type:'audio/wav'});
  }
  function browserState(){const song=findPlayerTrack(activeId)||{};if(Number.isFinite(fileAudio.duration))song.duration=fileAudio.duration;applyState({song:{...song,sourceSongId:fileAudio._sourceSongId||null},position:fileAudio.currentTime,duration:fileAudio.duration||0,playing:!fileAudio.paused,mode:browserMode,favorite:listRows.find(l=>l.id==='1')?.songs.includes(activeId),lyric:fileAudio._lyric||[],lyricPlain:song.lyricPlain||''})}
  ['play','pause','timeupdate','loadedmetadata','seeked','ratechange'].forEach(event=>fileAudio.addEventListener(event,browserState));
  fileAudio.addEventListener('error',()=>toast('音频读取失败：文件格式不支持或文件已不可用'));
  fileAudio.addEventListener('ended',()=>{
    if (practice?.finishAtEnd()) return;
    if (browserMode===2) { fileAudio.currentTime=0; void fileAudio.play(); }
    else if (playingWork) browserState();
    else void perform('next');
  });
  window.addEventListener('beforeunload',save);
  if('mediaSession' in navigator){['play','pause','previoustrack','nexttrack'].forEach((key,i)=>{try{navigator.mediaSession.setActionHandler(key,()=>perform(['toggle','pause','previous','next'][i]))}catch{}})}
  installControls();
  renderPreparationQueue();
  const originalApplyMode=applyPlayerMode;applyPlayerMode=()=>{
    originalApplyMode();
    $('#karaokeModeToggle').setAttribute('aria-checked',String(!listenOnly));
    syncMiniMode();
  };
  listenOnly=!persistedMode;appRoot.classList.toggle('listen-only',listenOnly);applyPlayerMode();
  clearInterval(playTimer);stopPlayback();$('#singTitle').textContent='尚未选择歌曲';$('#musicTitle').textContent='尚未选择歌曲';$('#miniTitle').textContent='尚未选择歌曲';
  if (!native) {
    const button=$('#recordButton');
    setRecordingControl('idle');
    import(new URL('sing-feedback.js',document.currentScript.src)).then(({setup})=>{
      practice=setup({audio:fileAudio,page:$('#homePage'),panel:$('.pitch-panel'),showStageScore,setRecordingControl,
        songInfo:()=>{const s=track(fileAudio._sourceSongId || activeId) || {};
          return {songId:s.id,title:s.title,artist:s.artist,album:s.album,genre:s.genre,sourceCover:s.cover || '',backingUrl:fileAudio._karaokeBackingUrl || s.accompaniment?.url};},
        lyrics:()=>fileAudio._lyric || [],offset:()=>lyricOffset,notify:toast,setNoticeHint:setStageNoticeHint});
      bindBackingVolume();
      practice.source(guideUrl);
      practice.setReferenceArtist(player.song?.artist);
      button.onclick=practice.toggle;
    }).catch(()=>{button.onclick=()=>toast('跟唱模块加载失败，请刷新重试');});
  } else {
    $('#recordButton').onclick=()=>perform(['starting','recording'].includes(player.karaoke?.status)?'recordStop':'recordStart');
    import('./sing-native-feedback.js').then(({setupNativeFeedback})=>{
      nativeFeedback=setupNativeFeedback({page:$('#homePage'),panel:$('.pitch-panel'),request,perform,notify:toast,setNoticeHint:setStageNoticeHint});
      bindBackingVolume();
      if(player.song)renderKaraoke(player,Number(player.position)||0);
    }).catch(()=>toast('音准与节奏界面加载失败'));
  }
  appRoot.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{
    const popover=$('#volumePopover');
    popover.hidden=!popover.hidden;
    b.setAttribute('aria-expanded',String(!popover.hidden));
    $('#quickVolume').setAttribute('aria-label','原唱音量');
    $('#quickVolume').disabled=native ? !isKaraokePlayback() : !guideUrl;
    $('#quickVolume').value=Math.round((native ? Number(player.karaokeGuideGain)||0 : guideLevel)*100);
    if (!native && !guideUrl && !popover.hidden) toast('这首歌没有独立原唱人声');
    $('#quickVolumeValue').textContent=$('#quickVolume').value+'%';
  });
  $('#quickVolume').oninput=async e=>{
    const value=Number(e.target.value);
    $('#quickVolumeValue').textContent=value+'%';
    if (!native) {
      guideLevel=value/100;
      localStorage.setItem(guideGainKey,String(guideLevel));
      syncGuide();
      return;
    }
    player.karaokeGuideGain=value/100;
    await perform('karaokeGuide',{gain:value/100});
  };
  if(native)Promise.all([perform('webSettings'),perform('playbackSettings'),perform('playbackOptions')]).then(([values,flags,options])=>{if(values){webSettings={...webSettings,...values};Object.assign(playbackPrefs,flags||{},options||{});applyWebSettings();renderLibrary()}});else applyWebSettings();
  listRows=saved.playlists||[];
  if (!listRows.some(list=>list.id==='1')) listRows.unshift({id:'1',name:'我的最爱',songs:[]});
  renderLibrary();
  if(saved.tabOrder)saved.tabOrder.forEach(id=>{const tab=[...appRoot.querySelectorAll('[data-category]')].find(t=>t.dataset.category===id);if(tab)tab.parentElement.append(tab)});
  if(Array.isArray(saved.tabs)&&saved.tabs.length)appRoot.querySelectorAll('[data-category]').forEach(tab=>tab.hidden=!saved.tabs.includes(tab.dataset.category));
  const enabledTabs=[...appRoot.querySelectorAll('[data-category]')].filter(tab=>!tab.hidden);
  if(!enabledTabs.length){
    const songsTab=$('[data-category="songs"]');
    songsTab.hidden=false;
    enabledTabs.push(songsTab);
  }
  if(!enabledTabs.some(tab=>tab.dataset.category===libraryCategory)){libraryCategory=enabledTabs[0].dataset.category;renderLibrary()}
  const browserLibraryReady = native ? null : restoreFiles();
  if(native)void refreshLibrary();
})();
