/* 黑绿网页界面与 APlayer 原生服务的适配层。外部文件名、标签、歌词只使用 textContent。 */
(() => {
  'use strict';
  const host = window.MusicHost;
  const pending = new Map();
  let serial = 0, tracks = [], listRows = [], queue = [], activeId = '', player = {}, filter = null;
  let lyricVisible = false, lyricOffset = 0, sortKey = 'title', sortDirection = 1;
  const native = !!host;
  const fileAudio = new Audio();
  const browserFiles = new Map();
  const saved = readSaved();
  let browserPlaying = false, browserSpeed = 1, browserMode = 0, sleepTimer, browserEq, audioContext;
  let browserHistories = saved.history || [];
  let visibleIds = [], persistedMode = saved.karaoke !== false;
  const playlistSort=saved.playlistSort||{};
  const sheet = document.createElement('dialog');
  sheet.id = 'musicTools';
  sheet.innerHTML = '<div class="row"><h2 id="toolTitle"></h2><button id="toolClose" class="close" aria-label="关闭">×</button></div><div id="toolBody"></div>';
  appRoot.append(sheet);
  $('#toolClose').onclick = () => sheet.close();
  $('#libraryPage>.hint').textContent = native ? '手机音乐库' : '导入本机音乐即可播放，歌曲与歌单保存在当前浏览器';
  const folderTab = document.createElement('button');
  folderTab.dataset.category = 'folder'; folderTab.role = 'tab'; folderTab.textContent = '文件夹';
  folderTab.setAttribute('aria-selected','false'); $('.library-tabs').append(folderTab);
  const remoteTab = document.createElement('button'); remoteTab.role = 'tab'; remoteTab.textContent = '远程'; remoteTab.dataset.category = 'remote'; remoteTab.setAttribute('aria-selected','false'); $('.library-tabs').append(remoteTab);
  const lyricsButton = button('歌词', () => { lyricVisible = !lyricVisible; $('#musicLyricPanel').hidden = !lyricVisible; $('.music-cover').hidden = lyricVisible; lyricsButton.setAttribute('aria-pressed', String(lyricVisible)); });
  lyricsButton.id = 'showMusicLyrics'; lyricsButton.setAttribute('aria-pressed','false'); $('.music-header').insertBefore(lyricsButton, $('#musicMore'));
  const lyricPanel = document.createElement('div'); lyricPanel.id='musicLyricPanel'; lyricPanel.hidden=true; lyricPanel.setAttribute('aria-label','歌词'); $('.music-cover').after(lyricPanel);
  const heart=button('♡',()=>perform('favorite',{id:activeId})); heart.id='musicFavorite'; heart.setAttribute('aria-label','收藏歌曲'); $('.music-info').append(heart);

  function readSaved(){try{return JSON.parse(localStorage.getItem('karaoke-player-v1')||'{}')}catch{return {}}}
  function save(){try{localStorage.setItem('karaoke-player-v1',JSON.stringify({playlists:listRows,history:browserHistories,karaoke:!listenOnly,speed:browserSpeed,mode:browserMode,current:activeId,position:fileAudio.currentTime,queue:queue.map(t=>t.id),playlistSort,tabs:Array.from(appRoot.querySelectorAll('[data-category]')).filter(t=>!t.hidden).map(t=>t.dataset.category)}))}catch{toast('浏览器未允许保存设置')}}
  function request(action,args={}){
    if(!native)return browserRequest(action,args);
    return new Promise((resolve,reject)=>{const id=String(++serial); const timer=setTimeout(()=>{pending.delete(id);reject(new Error('操作超时，请检查手机服务'))},30000);pending.set(id,{resolve,reject,timer});host.request(JSON.stringify({id,action,args}));});
  }
  async function perform(action,args={}){try{const result=await request(action,args);if(['enqueue','speed','sleep','eqSave','desktopLyrics','lyricsImport','lyricsReload','lyricsOffset'].includes(action))toast('已更新');return result}catch(e){toast(e.message);return null}}
  window.NativeMusic = {
    receive(event,data){
      if(event==='notice'){toast(String(data));return}
      if(event==='reply'){const p=pending.get(data.id);if(!p)return;clearTimeout(p.timer);pending.delete(data.id);data.ok?p.resolve(data.data):p.reject(new Error(data.error));}
      if(event==='library')applyLibrary(data);
      if(event==='state')applyState(data);
    },
    back(){if(!$('#libraryDrawer').hidden){closeLibraryDrawer();return}const dialog=appRoot.querySelector('dialog[open]');if(dialog){dialog.close();return}if(!$('#libraryPage').hidden&&native){perform('background');return}navigate('library');}
  };
  function applyLibrary(data){tracks=data.songs||[];listRows=data.playlists||[];browserHistories=data.history||browserHistories;renderLibrary();}
  function track(id){return tracks.find(t=>t.id===id)||player.song;}
  function time(n){n=Math.max(0,Math.floor(Number(n)||0));return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')}
  function cover(element,item){element.replaceChildren();if(item?.cover){const img=document.createElement('img');img.src=item.cover;img.alt='';img.onerror=()=>{img.remove();element.textContent='♫'};element.append(img)}else element.textContent='♫';}
  function applyState(data){
    player=data;if(native)lyricOffset=-(data.lyricOffset||0);const song=data.song;
    if(song?.id && song.id!=='-1' && song.id!=='0')activeId=song.id;
    playing=!!data.playing; clearInterval(playTimer);
    const duration=Math.max(0,Number(data.duration||song?.duration)||0),position=Math.max(0,Number(data.position)||0);
    if(song?.title){$('#singTitle').textContent=song.title;$('#miniTitle').textContent=song.title;$('#musicTitle').textContent=song.title;$('#drawerSong').textContent=song.title;}
    const meta=[song?.artist,song?.album].filter(Boolean).join(' · ');
    $('#miniMeta').textContent=meta;$('#musicArtist').textContent=song?.artist||'未知歌手';$('#musicAlbum').textContent=song?.album||'未知专辑';
    ['#seek','#musicSeek'].forEach(s=>{const el=$(s);el.max=duration||1;if(document.activeElement!==el)el.value=position;el.setAttribute('aria-valuetext',time(position)+' / '+time(duration));});
    $('#musicElapsed').textContent=time(position);$('.music-times span:last-child').textContent=time(duration);
    $('.song-seek-card').style.setProperty('--song-progress',(duration?position/duration*100:0)+'%');
    ['#musicPlay','#miniPlay','#singPlay'].forEach(s=>{$(s).textContent=playing?'Ⅱ':'▶';$(s).setAttribute('aria-label',playing?'暂停':'播放')});
    $('#musicRepeat').textContent=['↻','⤨','↻¹'][native?data.mode-1:data.mode]||'↻';$('#musicRepeat').setAttribute('aria-label',['列表循环','随机播放','单曲循环'][native?data.mode-1:data.mode]||'列表循环');
    $('#musicFavorite').textContent=data.favorite?'♥':'♡';$('#musicFavorite').setAttribute('aria-pressed',String(!!data.favorite));
    $('#drawerSongStatus').textContent=playing?'正在播放':'当前歌曲';
    const nextCover=song?.cover||'';if($('.music-cover').dataset.cover!==nextCover){$('.music-cover').dataset.cover=nextCover;cover($('.music-cover'),song);cover($('.mini-open .mini-cover'),song);cover($('.drawer-cover'),song)}
    renderLyrics(data.lyric||[],position);
  }
  function renderLyrics(lines,position){
    const root=$('#musicLyricPanel');const key=JSON.stringify(lines);
    if(root.dataset.lines!==key){root.dataset.lines=key;root.replaceChildren();if(!lines.length){root.textContent='暂无歌词，可在更多中导入 LRC';return}lines.forEach(line=>{const b=button(line.text,()=>perform('seek',{seconds:line.time+lyricOffset}));b.dataset.time=line.time;if(line.words?.length){b.replaceChildren();line.words.forEach(word=>{const span=document.createElement('span');span.textContent=word.text;span.dataset.time=word.time;b.append(span)})}if(line.translation){const small=document.createElement('small');small.textContent=line.translation;b.append(small)}root.append(b)});}
    const children=Array.from(root.querySelectorAll('button'));let index=-1;children.forEach((b,i)=>{if(Number(b.dataset.time)+lyricOffset<=position)index=i});children.forEach((b,i)=>{b.classList.toggle('current',i===index);b.querySelectorAll('span[data-time]').forEach(w=>w.classList.toggle('sung',Number(w.dataset.time)+lyricOffset<=position))});
  }
  function button(text,fn){const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=fn;return b}
  function openTool(title){sheet.classList.remove('settings-page');$('#toolClose').textContent='×';$('#toolClose').setAttribute('aria-label','关闭');$('#toolClose').onclick=()=>sheet.close();$('#toolTitle').textContent=title;$('#toolBody').replaceChildren();openPhoneDialog(sheet);return $('#toolBody')}
  function input(body,label,value='',type='text'){const l=document.createElement('label');l.className='tool-field';l.textContent=label;const el=document.createElement('input');el.type=type;el.value=value;l.append(el);body.append(l);return el}
  function action(body,text,fn){const b=button(text,fn);b.className='tool-action';body.append(b);return b}
  function info(body,text){const p=document.createElement('p');p.textContent=text;body.append(p);return p}
  function category(){return libraryCategory;}
  function visibleTracks(){
    let songs=tracks.filter(t=>!deletedSongs.has(t.id));const query=$('#songSearch').value.trim().toLocaleLowerCase();
    songs=songs.filter(t=>[t.title,t.artist,t.album,t.path].join(' ').toLocaleLowerCase().includes(query));
    if(libraryScope==='history')songs=songs.filter(t=>browserHistories.some(h=>h.id===t.id)).sort((a,b)=>(browserHistories.find(h=>h.id===b.id)?.at||0)-(browserHistories.find(h=>h.id===a.id)?.at||0));
    else if(libraryScope==='recent')songs.sort((a,b)=>(b.modified||0)-(a.modified||0));
    else songs.sort((a,b)=>sortDirection*(sortKey==='duration'?(a.duration||0)-(b.duration||0):String(a[sortKey]||'').localeCompare(String(b[sortKey]||''),'zh-CN')));
    if(filter){if(filter.type==='playlist'){const list=listRows.find(l=>l.id===filter.id);songs=songs.filter(t=>(list?.songs||[]).includes(t.id));const order=playlistSort[filter.id];if(order)songs.sort((a,b)=>order.direction*(order.key==='duration'?(a.duration||0)-(b.duration||0):String(a[order.key]||'').localeCompare(String(b[order.key]||''),'zh-CN')));else songs.sort((a,b)=>(list?.songs||[]).indexOf(a.id)-(list?.songs||[]).indexOf(b.id));}else songs=songs.filter(t=>t[filter.type]===filter.id)}
    if(category()==='ready')songs=[]; // 听歌引擎不把原曲伪装成已分离伴奏。
    return songs;
  }
  renderLibrary = function(){
    const collection=['album','artist','genre','folder','playlist'].includes(category())&&!filter;
    $('#collectionToolbar').hidden=!collection&&!filter;$('#collectionBack').hidden=!filter;$('.view-switch').hidden=!collection;
    $('#collectionList').hidden=!collection;$('#libraryList').hidden=collection;$('.library-heading').hidden=collection;
    $('#newPlaylist').hidden=category()!=='playlist'||!!filter;$('#batchToolbar').hidden=!editMode||collection;
    $('#libraryList').replaceChildren();$('#collectionList').replaceChildren();$('#libraryEmpty').hidden=true;
    if(category()==='remote'){showRemote();return}
    if(collection){renderGroups();return}
    const songs=visibleTracks();visibleIds=songs.map(s=>s.id);visibleSongNames=visibleIds;
    $('#songCount').textContent='全部播放('+songs.length+')';$('#collectionHeading').textContent=filter?.name||filter?.id||'';if(filter?.type==='playlist'){$('#collectionHeading').append(button('管理',()=>playlistActions(filter.id)))}
    $('#libraryEmpty').hidden=!!songs.length;$('#libraryEmpty h2').textContent=libraryScope==='history'?'还没有播放记录':'暂无歌曲';$('#libraryEmpty p').textContent='点击上方扫描或导入音乐。';$('#libraryImport').hidden=true;
    songs.forEach(song=>{
      const row=document.createElement('article');row.className='library-song';
      if(editMode){const c=document.createElement('input');c.type='checkbox';c.className='song-check';c.checked=checkedSongs.has(song.id);c.setAttribute('aria-label','选择 '+song.title);c.onchange=()=>{c.checked?checkedSongs.add(song.id):checkedSongs.delete(song.id);updateBatchToolbar()};row.append(c)}
      const head=button('',()=>play(song.id,false));head.className='library-song-head';head.setAttribute('aria-label','播放 '+song.title);
      const art=document.createElement('span');art.className='mini-cover';cover(art,song);
      const text=document.createElement('div');text.className='library-info';const h=document.createElement('h3');h.textContent=song.title;const p=document.createElement('p');p.textContent=(song.artist||'未知歌手')+' · '+(song.album||'未知专辑')+' · '+time(song.duration);text.append(h,p);head.append(art,text);row.append(head);
      row.append(button('⋮',()=>songActions(song)));row.lastChild.className='song-more';row.lastChild.setAttribute('aria-label','歌曲操作 '+song.title);$('#libraryList').append(row);
    });updateBatchToolbar();
  };
  function renderGroups(){
    const query=$('#songSearch').value.toLowerCase();let entries;
    if(category()==='playlist')entries=listRows.map(l=>({id:l.id,title:l.name,songs:tracks.filter(t=>l.songs.includes(t.id))}));
    else {const groups=new Map();tracks.forEach(t=>{const key=t[category()]||'未知';if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t)});entries=Array.from(groups,([id,songs])=>({id,title:category()==='folder'?id.split(/[\\/]/).pop():id,songs}));}
    entries=entries.filter(e=>e.title.toLowerCase().includes(query));$('#collectionHeading').textContent=entries.length+' 项';$('#collectionList').className='collection-list '+collectionView;
    entries.forEach(e=>{const tile=button('',()=>{filter={type:category(),id:e.id,name:e.title};$('#songSearch').value='';renderLibrary()});tile.className='collection-tile';tile.setAttribute('aria-label','打开 '+e.title);const art=document.createElement('span');art.className='collection-art';cover(art,category()==='artist'&&e.songs[0]?.artistCover?{cover:e.songs[0].artistCover}:e.songs[0]);const caption=document.createElement('span');caption.className='collection-caption';const title=document.createElement('strong');title.textContent=e.title;const small=document.createElement('small');small.textContent=e.songs.length+' 首';caption.append(title,small);tile.append(art,caption);$('#collectionList').append(tile)});
    if(category()==='playlist'&&filter)playlistActions(filter.id);
  }
  getSongMeta = name=>{const s=tracks.find(t=>t.id===name||t.title===name)||player.song||{};return {artist:s.artist||'未知歌手',album:s.album||'未知专辑',genre:s.genre||'未知流派'}};
  syncMusicPlayer = ()=>{}; syncMiniPlayer = ()=>{}; // 服务状态是唯一事实来源，不再让演示计时器覆盖它。
  async function play(id,open=true){const result=await perform('play',{id,queue:visibleIds.length?visibleIds:tracks.map(t=>t.id)});if(result!==null&&open)navigate(listenOnly?'music':'home')}
  function installControls(){
    ['#singPlay','#musicPlay','#miniPlay'].forEach(id=>$(id).onclick=()=>perform('toggle'));
    ['#musicNext','#nextSong','#miniNext'].forEach(id=>$(id).onclick=()=>perform('next'));
    ['#musicPrevious','#previousSong'].forEach(id=>$(id).onclick=()=>perform('previous'));
    ['#seek','#musicSeek'].forEach(id=>$(id).oninput=e=>perform('seek',{seconds:Number(e.target.value)}));
    $('#musicVolume').oninput=e=>{$('#musicVolumeValue').textContent=e.target.value+'%';perform('volume',{value:Number(e.target.value)/100})};
    $('#musicRepeat').onclick=()=>perform('mode');$('#musicQueue').onclick=queueSheet;$('#musicMore').onclick=playerTools;
    $('#shuffleSongs').onclick=async()=>{if(!visibleIds.length)return;await perform('play',{id:visibleIds[0],queue:visibleIds});};
    $('#sortSongs').onclick=()=>{const body=openTool('歌曲排序');['title','artist','album','duration','modified'].forEach((key,i)=>action(body,['歌名','歌手','专辑','时长','修改时间'][i],()=>{sortKey=key;if(filter?.type==='playlist')playlistSort[filter.id]={key,direction:sortDirection};save();sheet.close();renderLibrary()}));action(body,sortDirection===1?'改为降序':'改为升序',()=>{sortDirection*=-1;if(filter?.type==='playlist')playlistSort[filter.id]={key:sortKey,direction:sortDirection};save();sheet.close();renderLibrary()})};
    appRoot.querySelectorAll('[data-category]').forEach(b=>b.onclick=()=>{libraryCategory=b.dataset.category;libraryScope='all';filter=null;collectionDetail=null;appRoot.querySelectorAll('[data-category]').forEach(t=>t.setAttribute('aria-selected',String(t===b)));renderLibrary()});
    $('#collectionBack').onclick=()=>{filter=null;$('#songSearch').value='';renderLibrary()};$('#gridView').onclick=()=>{collectionView='grid';renderLibrary()};$('#listView').onclick=()=>{collectionView='list';renderLibrary()};
    $('#newPlaylist').onclick=()=>{const body=openTool('新建歌单');const name=input(body,'歌单名称');action(body,'创建',async()=>{if(!name.value.trim())return toast('请输入名称');if(await perform('playlistCreate',{name:name.value.trim()})!==null)sheet.close()})};
    $('#libraryFilter').onclick=()=>{const b=openTool('筛选歌曲');[['all','全部歌曲'],['history','播放历史'],['recent','最近新增']].forEach(([scope,label])=>action(b,label,()=>{libraryScope=scope;filter=null;sheet.close();renderLibrary()}))};
    $('#librarySort').onclick=()=>$('#sortSongs').click();
    $('#libraryDensity').onclick=()=>{const compact=appRoot.classList.toggle('compact-song-list');$('#libraryDensity').setAttribute('aria-pressed',String(compact))};
    $('#librarySelect').onclick=()=>{editMode=!editMode;appRoot.classList.toggle('edit-mode',editMode);checkedSongs.clear();$('#librarySelect').setAttribute('aria-pressed',String(editMode));renderLibrary()};
    $('#librarySettingsButton').onclick=appSettings;
    const modeChange=$('#drawerKaraokeToggle').onclick;$('#drawerKaraokeToggle').onclick=()=>{modeChange();save()};
    const settingsItem=appRoot.querySelector('[data-drawer="settings"]');settingsItem.onclick=()=>{closeLibraryDrawer();appSettings()};
    const exitItem=appRoot.querySelector('[data-drawer="exit"]');exitItem.onclick=()=>{closeLibraryDrawer();perform(native?'exit':'pause')};
    appRoot.querySelectorAll('[data-drawer="all"],[data-drawer="history"],[data-drawer="recent"]').forEach(b=>b.onclick=()=>{closeLibraryDrawer();libraryScope=b.dataset.drawer;libraryCategory='songs';filter=null;navigate('library')});
    $('#deleteSongs').onclick=()=>{const body=openTool('从曲库隐藏');info(body,'仅隐藏选中歌曲，不删除手机原文件。');action(body,'确认隐藏',()=>{checkedSongs.forEach(id=>deletedSongs.add(id));checkedSongs.clear();sheet.close();renderLibrary()})};
  }
  async function queueSheet(){const data=await perform('queue');if(!data)return;queue=data;const body=openTool('播放队列 · '+queue.length+' 首');queue.forEach((s,index)=>{const row=document.createElement('div');row.className='tool-row';row.append(button(s.title,()=>{sheet.close();perform('play',{id:s.id,queue:queue.map(t=>t.id)})}));if(index>0)row.append(button('上移',async()=>{const ids=queue.map(t=>t.id);[ids[index-1],ids[index]]=[ids[index],ids[index-1]];await perform('queueSave',{songs:ids});sheet.close();queueSheet()}));row.append(button('移除',async()=>{await perform('queueRemove',{id:s.id});sheet.close();queueSheet()}));body.append(row)})}
  function songActions(song){const body=openTool(song.title);action(body,'立即播放',()=>{sheet.close();play(song.id)});action(body,'下一首播放',()=>perform('enqueue',{id:song.id,next:true}));action(body,'加入播放队列',()=>perform('enqueue',{id:song.id}));action(body,'收藏／取消收藏',()=>perform('favorite',{id:song.id}));action(body,'加入歌单',()=>selectPlaylist(song.id));action(body,'编辑标签',()=>tagEditor(song));action(body,'文件信息',()=>{const b=openTool('歌曲信息');Object.entries({歌名:song.title,歌手:song.artist,专辑:song.album,流派:song.genre,时长:time(song.duration),位置:song.path}).forEach(([k,v])=>info(b,k+'：'+(v||'未知'))) });if(native)action(body,'删除原文件',()=>{const b=openTool('删除原文件');info(b,'删除手机上的这首原始音频，系统还会要求确认。');action(b,'继续到系统确认',async()=>{const result=await perform('deleteAudio',{id:song.id});if(result?.message)toast(result.message)})});if(!listenOnly)action(body,'K歌／分离',()=>{sheet.close();toast('人声分离模型尚未接入；请先准备伴奏文件')})}
  function selectPlaylist(id){const body=openTool('加入歌单');listRows.forEach(list=>action(body,list.name,async()=>{const songs=Array.from(new Set([...list.songs,id]));if(await perform('playlistSave',{id:list.id,name:list.name,songs})!==null){sheet.close();toast('已加入歌单')}}));}
  function playlistActions(id){const list=listRows.find(l=>l.id===id);if(!list)return;const body=openTool('管理歌单');const name=input(body,'名称',list.name);action(body,'保存名称',()=>perform('playlistSave',{...list,name:name.value}));action(body,'导出 M3U',()=>download(list.name+'.m3u','#EXTM3U\n'+list.songs.map(id=>{const t=track(id);return '#EXTINF:'+Math.floor(t?.duration||0)+','+(t?.title||id)+'\n'+(t?.path||id)}).join('\n')));action(body,'移除歌曲',()=>{const b=openTool('移除歌单歌曲');list.songs.forEach(id=>action(b,track(id)?.title||id,async()=>{await perform('playlistSave',{...list,songs:list.songs.filter(s=>s!==id)});sheet.close()}))});if(list.id!=='1')action(body,'删除歌单',()=>{const b=openTool('确认删除歌单');info(b,'只删除歌单，不删除歌曲文件。');action(b,'确认删除',async()=>{await perform('playlistDelete',{id});sheet.close();filter=null;renderLibrary()})})}
  function playerTools(){const body=openTool('播放设置');action(body,'播放队列',queueSheet);action(body,'播放速度',()=>{const b=openTool('播放速度');[.5,.75,1,1.25,1.5,2].forEach(value=>action(b,value+'×',()=>perform('speed',{value})))});action(body,'睡眠定时',()=>{const b=openTool('定时停止');[0,15,30,45,60,90].forEach(minutes=>action(b,minutes?minutes+' 分钟':'取消定时',()=>perform('sleep',{minutes})))});action(body,'均衡器',equalizerSheet);action(body,'重新搜索歌词',()=>perform('lyricsReload'));action(body,'歌词来源与优先级',lyricSources);action(body,'导入歌词',()=>pickFiles('.lrc,.txt',importLyrics));action(body,'歌词时间偏移',()=>{const b=openTool('歌词偏移');const offset=input(b,'偏移秒数',String(lyricOffset),'number');action(b,'应用',()=>{const n=Number(offset.value);if(Number.isFinite(n)&&Math.abs(n)<=600){if(native){perform('lyricsOffset',{seconds:n});lyricOffset=0}else{lyricOffset=n;const current=tracks.find(t=>t.id===activeId);if(current){current.lyricOffset=n;persistFile(current,browserFiles.get(activeId))}}sheet.close()}else toast('请输入 -600 到 600 秒')})});action(body,'状态栏歌词',()=>{const b=openTool('状态栏歌词');action(b,'开启',()=>perform('statusLyrics',{enabled:true}));action(b,'关闭',()=>perform('statusLyrics',{enabled:false}))});action(body,'悬浮歌词',()=>{const b=openTool('悬浮歌词');info(b,'安卓需要系统悬浮窗授权。');action(b,'开启',()=>perform('desktopLyrics',{enabled:true}));action(b,'关闭',()=>perform('desktopLyrics',{enabled:false}))});const volume=input(body,'音量（0–100）',String(Math.round(fileAudio.volume*100)),'range');volume.min=0;volume.max=100;volume.oninput=()=>perform('volume',{value:Number(volume.value)/100});}
  async function equalizerSheet(){const eq=await perform('eq');if(!eq)return;const body=openTool('均衡器');if(native&&!eq.values.length){info(body,'当前设备使用系统音效控制面板。');action(body,'打开系统均衡器',()=>perform('eqSystem'));return}const enabled=input(body,'启用','','checkbox');enabled.checked=eq.enabled;enabled.onchange=()=>perform('eqSave',{enabled:enabled.checked});eq.values.forEach((band,index)=>{const slider=input(body,Math.round(band.hz/1000)+' Hz',band.level,'range');slider.min=eq.min;slider.max=eq.max;slider.step=100;slider.onchange=()=>perform('eqSave',{enabled:enabled.checked,band:index,level:Number(slider.value)})});}

  async function lyricSources(){
    const sources=await perform('lyricSources');if(!sources)return;
    const body=openTool('歌词来源');sources.forEach(source=>action(body,source.name,()=>perform('lyricSource',{id:source.id})));
    action(body,'调整自动搜索优先级',async()=>{const values=await perform('lyricPriority');if(!values)return;const b=openTool('歌词优先级');const order=Array.isArray(values)?values:[];const names={Embedded:'内嵌歌词',Local:'本地歌词',Kugou:'酷狗歌词',Netease:'网易歌词',Qq:'QQ歌词',Ignore:'不再搜索'};function redraw(){b.replaceChildren();order.forEach((id,index)=>{const row=document.createElement('div');row.className='tool-row';row.append(document.createTextNode(names[id]||id));if(index>0)row.append(button('上移',()=>{[order[index-1],order[index]]=[order[index],order[index-1]];redraw()}));b.append(row)});action(b,'保存优先级',()=>perform('lyricPrioritySave',{sources:order}))}redraw()});
  }
  function tagEditor(song){const body=openTool('歌曲标签');const fields={};['title','artist','album','genre'].forEach((key,i)=>fields[key]=input(body,['歌名','歌手','专辑','流派'][i],song[key]||''));info(body,native?'保存将请求系统授予该文件写权限。':'浏览器只保存曲库标签，不改写原音频文件。');action(body,'保存',async()=>{const args={id:song.id};Object.entries(fields).forEach(([k,v])=>args[k]=v.value);const result=await perform('tagSave',args);if(result){toast(result.message||'已保存');sheet.close();renderLibrary()}})}
  const settingsCategories=[
    ['common','常规','常规功能、扫描与语言','tune'],['play','播放','播放方式与音频焦点','play'],
    ['color','色彩','主题颜色与界面外观','color'],['library','曲库','曲库展示与排序方式','library'],
    ['playing','播放界面','播放界面布局与显示行为','screen'],['cover','封面','封面显示与下载选项','cover'],
    ['lyric','歌词','桌面歌词、状态栏歌词与来源','lyric'],['notification','通知栏','通知样式与控制选项','notification'],
    ['other','其他','均衡器、更新与应用信息','info']
  ];
  const settingIcons={tune:'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-8 0v6',play:'m8 4 12 8-12 8z',color:'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3a5 5 0 0 0 0-10z',library:'M4 3h4v18H4zm6 0h4v18h-4zm6 0h4v18h-4',screen:'M3 4h18v14H3zm5 17h8',cover:'M3 3h18v18H3zm9 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8',lyric:'M4 4h16v13H9l-5 4zm4 4h8m-8 4h6',notification:'M5 17h14l-2-3V9a5 5 0 0 0-10 0v5zm5 3h4',info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18m0 7v7m0-11v1'};
  function settingsPage(title,back=()=>sheet.close()){
    const body=openTool(title);sheet.classList.add('settings-page');$('#toolClose').textContent='‹';$('#toolClose').setAttribute('aria-label',title==='设置'?'返回曲库':'返回设置');$('#toolClose').onclick=back;return body;
  }
  function appSettings(){
    const body=settingsPage('设置');
    settingsCategories.forEach(([id,title,description,icon])=>{
      const row=action(body,'',()=>settingCategory(id));row.classList.add('setting-category');
      const art=document.createElementNS('http://www.w3.org/2000/svg','svg');art.setAttribute('viewBox','0 0 24 24');art.setAttribute('aria-hidden','true');
      const path=document.createElementNS(art.namespaceURI,'path');path.setAttribute('d',settingIcons[icon]);art.append(path);
      const copy=document.createElement('span'),name=document.createElement('strong'),desc=document.createElement('small');name.textContent=title;desc.textContent=description;copy.append(name,desc);row.append(art,copy);
    });
  }
  function unavailable(body,title,reason='尚未接入网页设置'){
    const row=action(body,title,()=>{});row.disabled=true;const note=document.createElement('small');note.textContent=reason;row.append(note);
  }
  async function settingCategory(id){
    const category=settingsCategories.find(c=>c[0]===id),body=settingsPage(category[1],appSettings);
    const stillHere=()=>sheet.open&&sheet.classList.contains('settings-page')&&$('#toolTitle').textContent===category[1];
    async function nativeFields(names,options=false){
      if(!native){names.forEach(name=>unavailable(body,name,'安卓功能 · 网页不提供系统设置'));return}
      const values=await perform(options?'playbackOptions':'playbackSettings');if(!values||!stillHere())return;
      const choices={'自动播放':['插入耳机时','打开应用时','不自动播放'],'封面下载':['允许下载','仅Wi-Fi','不下载'],'解码器':['系统优先','FFmpeg优先'],'锁屏控制':['应用锁屏','系统媒体控制','关闭'],'回放增益模式':['曲目增益','专辑增益']};
      names.forEach(name=>{if(!(name in values))return;const value=values[name];
        if(typeof value==='boolean'){const field=input(body,name,'','checkbox');field.checked=value;field.onchange=()=>perform('playbackSettingSave',{name,value:field.checked})}
        else if(choices[name]){const label=document.createElement('label');label.className='tool-field';label.textContent=name;const select=document.createElement('select');choices[name].forEach((text,index)=>{const option=document.createElement('option');option.value=index;option.textContent=text;select.append(option)});select.value=value;select.onchange=()=>perform('playbackOptionSave',{name,value:Number(select.value)});label.append(select);body.append(label)}
        else{const field=input(body,name,value,'number');field.onchange=()=>perform('playbackOptionSave',{name,value:Number(field.value)})}
      });
    }
    if(id==='common'){
      await nativeFields(['扫描最小大小KB','锁屏控制'],true);if(!stillHere())return;
      unavailable(body,'黑名单');action(body,'手动扫描',()=>{if(!native)return pickFiles('audio/*',importFiles,true);const b=openTool('手动扫描');const path=input(b,'手机共享存储目录','/storage/emulated/0/Music');action(b,'开始扫描',()=>perform('scanFolder',{path:path.value}))});
      action(body,'导入歌单',()=>pickFiles('.m3u,.m3u8,.json',importPlaylist));action(body,'导出歌单',()=>{const b=openTool('导出歌单');listRows.forEach(list=>action(b,list.name,()=>download(list.name+'.m3u','#EXTM3U\n'+list.songs.map(id=>tracks.find(t=>t.id===id)?.path||id).join('\n'))))});
      action(body,'恢复已移除歌曲',()=>{deletedSongs.clear();renderLibrary();toast('已恢复当前曲库隐藏歌曲')});unavailable(body,'语言','当前使用简体中文');unavailable(body,'界面字体大小');await nativeFields(['摇动切歌','显示文件名']);
      action(body,'导入音乐',()=>native?perform('importAudio'):pickFiles('audio/*',importFiles,true));
    }else if(id==='play'){
      unavailable(body,'忽略音频焦点');await nativeFields(['断点续播','淡入淡出','回放增益','增益峰值保护','循环播放列表']);if(!stillHere())return;
      unavailable(body,'从外部打开音频时的操作');await nativeFields(['回放增益模式','前置增益dB','自动播放','解码器'],true);
    }else if(id==='color'){
      info(body,'按你的要求保留黑绿扁平美术。');[['深色主题','始终开启'],['纯黑主题','已开启'],['主题色','绿色 #00E887'],['强调色','绿色 #00E887'],['彩色导航栏','系统手势区颜色可在预览说明区调整']].forEach(([name,note])=>unavailable(body,name,note));
    }else if(id==='library'){
      info(body,'选择要在曲库显示的分类。');appRoot.querySelectorAll('[data-category]').forEach(tab=>{const box=input(body,tab.textContent,'','checkbox');box.checked=!tab.hidden;box.onchange=()=>{tab.hidden=!box.checked;save()}});
    }else if(id==='playing'){
      unavailable(body,'播放界面背景','沿用当前黑绿播放界面');unavailable(body,'底部功能栏','保留独立听歌页与K歌页');await nativeFields(['屏幕常亮']);
    }else if(id==='cover'){
      unavailable(body,'封面动画','当前采用静态扁平封面');unavailable(body,'忽略系统媒体库封面');await nativeFields(['封面下载'],true);if(stillHere())unavailable(body,'封面下载来源');
    }else if(id==='lyric'){
      const lyricsToggle=(title,command)=>action(body,title,()=>{const b=openTool(title);if(!native){info(b,'安卓系统功能，需要在手机端设置。');return}action(b,'开启',()=>perform(command,{enabled:true}));action(b,'关闭',()=>perform(command,{enabled:false}))});
      lyricsToggle('桌面歌词','desktopLyrics');await nativeFields(['显示歌词翻译']);if(!stillHere())return;lyricsToggle('状态栏歌词','statusLyrics');action(body,'歌词来源与优先级',lyricSources);
    }else if(id==='notification'){
      await nativeFields(['经典通知样式']);if(stillHere())unavailable(body,'通知栏背景');
    }else if(id==='other'){
      action(body,'均衡器',equalizerSheet);action(body,'关于',()=>{const b=settingsPage('关于',()=>settingCategory('other'));info(b,'人声分离 · 听歌与独立K歌 0.1.0');info(b,'听歌核心基于 rRemix/APlayer v2.1.3.1，遵循 GPL-3.0。');info(b,'网页主界面保留本项目黑绿美术；K歌录音与分离尚未接入。')});unavailable(body,'清除缓存','尚未接入，避免误删曲库及本地音频');
    }
  }



  async function playbackOptions(){
    const data=await perform('playbackOptions');if(!data)return;
    const body=openTool('播放行为与音效选项');
    const choices={'自动播放':['插入耳机时','打开应用时','不自动播放'],'封面下载':['允许下载','仅Wi-Fi','不下载'],'解码器':['系统优先','FFmpeg优先'],'锁屏控制':['应用锁屏','系统媒体控制','关闭'],'回放增益模式':['曲目增益','专辑增益']};
    Object.entries(data).forEach(([name,value])=>{
      if(choices[name]){const label=document.createElement('label');label.className='tool-field';label.textContent=name;const select=document.createElement('select');choices[name].forEach((text,index)=>{const o=document.createElement('option');o.textContent=text;o.value=index;select.append(o)});select.value=value;select.onchange=()=>perform('playbackOptionSave',{name,value:Number(select.value)});label.append(select);body.append(label)}
      else {const field=input(body,name,value,'number');field.onchange=()=>perform('playbackOptionSave',{name,value:Number(field.value)})}
    });
  }
  function showRemote(){
    const body=$('#collectionList');body.hidden=false;$('#libraryList').hidden=true;$('.library-heading').hidden=true;$('#collectionToolbar').hidden=true;body.className='remote-form';body.replaceChildren();
    const url=input(body,'WebDAV HTTPS 地址','','url'),user=input(body,'账号'),password=input(body,'密码','','password');
    async function browse(target,accountId){
      const args={url:target,user:user.value,password:password.value};
      const rows=await perform(accountId?'remoteBrowseSaved':'remoteList',accountId?{id:accountId,url:target}:args);if(!rows)return;
      const b=openTool('远程目录');action(b,'返回连接页',()=>sheet.close());
      rows.forEach(row=>action(b,(row.directory?'文件夹：':'音频：')+row.name,()=>{
        const path=new URL(row.path,target).href;
        if(row.directory)browse(path,accountId);
        else {sheet.close();perform(accountId?'remotePlaySaved':'remotePlay',accountId?{id:accountId,url:path,title:row.name}:{...args,url:path,title:row.name});navigate(listenOnly?'music':'home')}
      }));
    }
    action(body,'连接并列出文件',()=>browse(url.value));action(body,'连接 SMB 共享',smbSheet);
    action(body,'保存连接',async()=>{const b=openTool('保存连接');const name=input(b,'连接名称','我的网盘');action(b,'保存',async()=>{if(name.value.trim()&&await perform('remoteSave',{name:name.value.trim(),url:url.value,user:user.value,password:password.value})!==null){sheet.close();toast('已保存连接')}})});
    if(native)perform('remoteAccounts').then(accounts=>{if(accounts)accounts.forEach(a=>action(body,a.name,()=>browse(a.url,a.id)))});
  }


  function smbSheet(){
    const b=openTool('SMB 网络共享'),server=input(b,'服务器','smb://'),share=input(b,'共享名'),domain=input(b,'域（可留空）'),user=input(b,'账号'),password=input(b,'密码','','password');
    async function browse(path){const args={server:server.value,share:share.value,domain:domain.value,user:user.value,password:password.value};if(path)args.path=path;const rows=await perform('smbList',args);if(!rows)return;const pane=openTool('共享目录');rows.forEach(row=>action(pane,(row.directory?'文件夹：':'音频：')+row.name,()=>row.directory?browse(row.path):(perform('smbPlay',{...args,path:row.path,title:row.name}),sheet.close(),navigate(listenOnly?'music':'home'))))}
    action(b,'连接',()=>browse());
    action(b,'保存连接',()=>{const form=openTool('保存共享连接');const name=input(form,'连接名称','我的共享');action(form,'保存',()=>perform('smbSave',{name:name.value,server:server.value,share:share.value,domain:domain.value,user:user.value,password:password.value}))});
    if(native)perform('smbAccounts').then(accounts=>{if(accounts)accounts.forEach(account=>action(b,account.name,()=>browseSaved(account,account.root)))});
    async function browseSaved(account,path){const rows=await perform('smbSavedList',{id:account.id,path});if(!rows)return;const pane=openTool(account.name);rows.forEach(row=>action(pane,(row.directory?'文件夹：':'音频：')+row.name,()=>row.directory?browseSaved(account,row.path):(perform('smbSavedPlay',{id:account.id,path:row.path,title:row.name}),sheet.close(),navigate(listenOnly?'music':'home'))))}

  }
  function pickFiles(accept,callback,multiple=false){if(native){perform('importText').then(text=>{if(text!==null)Promise.resolve(callback([{name:accept.includes('lrc')?'歌词.lrc':'导入歌单.m3u',text:async()=>text}])).catch(e=>toast(e.message))});return}const picker=document.createElement('input');picker.type='file';picker.accept=accept;picker.multiple=multiple;picker.hidden=true;appRoot.append(picker);picker.onchange=()=>{Promise.resolve(callback(Array.from(picker.files||[]))).catch(e=>toast(e.message)).finally(()=>picker.remove())};picker.addEventListener('cancel',()=>picker.remove(),{once:true});picker.click();}
  async function importFiles(files){for(const file of files){const id=String(Date.now())+'-'+(++serial);browserFiles.set(id,file);tracks.push({id,title:file.name.replace(/\.[^.]+$/,''),artist:'未知歌手',album:'本地导入',genre:'未知流派',duration:0,path:file.name,folder:file.webkitRelativePath?.split('/').slice(0,-1).join('/')||'本地导入',modified:file.lastModified/1000,url:URL.createObjectURL(file)});await persistFile(tracks[tracks.length-1],file);}renderLibrary();toast('已导入 '+files.length+' 首音频')}
  async function importPlaylist(files){if(!files.length)return;const text=await files[0].text();let paths;try{const obj=JSON.parse(text);paths=obj.songs||obj}catch{paths=text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('#'))}if(!Array.isArray(paths))throw new Error('歌单格式无效');const matched=tracks.filter(t=>paths.some(p=>p===t.id||p===t.path||String(p).split(/[\\/]/).pop()===t.path?.split(/[\\/]/).pop())).map(t=>t.id);if(!matched.length)return toast('歌单歌曲尚未扫描到曲库');const result=await perform('playlistCreate',{name:files[0].name.replace(/\.[^.]+$/,'')});if(result!==null){const list=listRows.find(l=>l.name===files[0].name.replace(/\.[^.]+$/,''));await perform('playlistSave',{...list,songs:matched});toast('已导入 '+matched.length+' 首歌单曲目')}}
  async function importLyrics(files){if(!files.length)return;const text=await files[0].text();if(native){await perform('lyricsImport',{text});return}player.lyric=text.split(/\r?\n/).flatMap(line=>{const matches=[...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];const content=line.replace(/\[[^\]]*\]/g,'').trim();return matches.map(m=>({time:Number(m[1])*60+Number(m[2]),text:content}))}).sort((a,b)=>a.time-b.time);fileAudio._lyric=player.lyric;const current=tracks.find(t=>t.id===activeId);if(current){current.lyric=player.lyric;await persistFile(current,browserFiles.get(activeId))}renderLyrics(player.lyric,fileAudio.currentTime);toast('歌词已载入')}
  function download(name,text){if(native){perform('exportText',{name,text});return}const a=document.createElement('a');const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000)}

  async function browserRequest(action,args){
    const current=track(activeId);
    switch(action){
      case 'library':applyLibrary({songs:tracks,playlists:listRows,history:browserHistories});return true;
      case 'play':{const song=track(args.id);if(!song?.url)throw Error('请先导入本机音频');activeId=song.id;queue=(args.queue||tracks.map(s=>s.id)).map(id=>tracks.find(t=>t.id===id)).filter(Boolean);fileAudio._lyric=song.lyric||[];lyricOffset=song.lyricOffset||0;fileAudio.src=song.url;await fileAudio.play();browserHistories=browserHistories.filter(h=>h.id!==song.id);browserHistories.unshift({id:song.id,at:Date.now(),count:1});if('mediaSession' in navigator)navigator.mediaSession.metadata=new MediaMetadata({title:song.title,artist:song.artist,album:song.album});save();return true;}
      case 'toggle':if(!fileAudio.src)throw Error('请先选择一首导入歌曲');if(fileAudio.paused)await fileAudio.play();else fileAudio.pause();return true;
      case 'pause':fileAudio.pause();return true;
      case 'seek':fileAudio.currentTime=Math.max(0,Math.min(fileAudio.duration||0,args.seconds));return true;
      case 'next':case 'previous':{if(!queue.length)throw Error('队列为空');let index=queue.findIndex(t=>t.id===activeId);index=browserMode===1?Math.floor(Math.random()*queue.length):(index+(action==='next'?1:-1)+queue.length)%queue.length;return browserRequest('play',{id:queue[index].id,queue:queue.map(t=>t.id)});}
      case 'mode':browserMode=(browserMode+1)%3;browserState();save();return true;
      case 'queue':return queue;
      case 'enqueue':{const s=track(args.id);if(!s)throw Error('歌曲不存在');if(!queue.some(t=>t.id===s.id))queue.splice(args.next?queue.findIndex(t=>t.id===activeId)+1:queue.length,0,s);toast('已加入队列');return true;}
      case 'queueSave':queue=args.songs.map(id=>tracks.find(t=>t.id===id)).filter(Boolean);return true;
      case 'queueRemove':queue=queue.filter(t=>t.id!==args.id);return true;
      case 'favorite':{const l=listRows.find(l=>l.id==='1');l.songs=l.songs.includes(args.id)?l.songs.filter(id=>id!==args.id):[...l.songs,args.id];save();browserState();return true;}
      case 'playlistCreate':if(listRows.some(l=>l.name===args.name))throw Error('已存在同名歌单');listRows.push({id:String(Date.now()),name:args.name,songs:[]});save();renderLibrary();return true;
      case 'playlistSave':{const at=listRows.findIndex(l=>l.id===args.id);if(at<0)throw Error('歌单不存在');listRows[at]={...listRows[at],...args};save();renderLibrary();return true;}
      case 'playlistDelete':listRows=listRows.filter(l=>l.id!==args.id);save();renderLibrary();return true;
      case 'clearHistory':browserHistories=[];save();renderLibrary();return true;
      case 'speed':fileAudio.playbackRate=args.value;browserSpeed=args.value;save();return true;
      case 'volume':fileAudio.volume=args.value;return true;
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
    try{const db=await database();const rows=await new Promise((resolve,reject)=>{const r=db.transaction('audio').objectStore('audio').getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();rows.forEach(row=>{browserFiles.set(row.id,row.file);tracks.push({...row.meta,url:URL.createObjectURL(row.file)})});browserSpeed=saved.speed||1;browserMode=saved.mode||0;fileAudio.playbackRate=browserSpeed;queue=(saved.queue||[]).map(id=>tracks.find(t=>t.id===id)).filter(Boolean);const current=tracks.find(t=>t.id===saved.current);if(current){activeId=current.id;fileAudio.src=current.url;fileAudio.addEventListener('loadedmetadata',()=>{fileAudio.currentTime=Math.min(saved.position||0,fileAudio.duration||0);browserState()},{once:true})}renderLibrary()}catch{}
  }
  function browserState(){const song=tracks.find(t=>t.id===activeId)||{};if(Number.isFinite(fileAudio.duration))song.duration=fileAudio.duration;applyState({song,position:fileAudio.currentTime,duration:fileAudio.duration||0,playing:!fileAudio.paused,mode:browserMode,favorite:listRows.find(l=>l.id==='1')?.songs.includes(activeId),lyric:fileAudio._lyric||[]})}
  ['play','pause','timeupdate','loadedmetadata','seeked','ratechange'].forEach(event=>fileAudio.addEventListener(event,browserState));
  fileAudio.addEventListener('error',()=>toast('音频读取失败：文件格式不支持或文件已不可用'));
  fileAudio.addEventListener('ended',()=>browserMode===2?(fileAudio.currentTime=0,fileAudio.play()):perform('next'));
  window.addEventListener('beforeunload',save);
  if('mediaSession' in navigator){['play','pause','previoustrack','nexttrack'].forEach((key,i)=>{try{navigator.mediaSession.setActionHandler(key,()=>perform(['toggle','pause','previous','next'][i]))}catch{}})}
  installControls();
  const originalApplyMode=applyPlayerMode;applyPlayerMode=()=>{originalApplyMode();$('.now-song-info p').textContent='原曲 · K歌伴奏尚未接入'};
  listenOnly=!persistedMode;appRoot.classList.toggle('listen-only',listenOnly);applyPlayerMode();
  clearInterval(playTimer);stopPlayback();$('#singTitle').textContent='尚未选择歌曲';$('#musicTitle').textContent='尚未选择歌曲';$('#miniTitle').textContent='尚未选择歌曲';
  $('#pick').onclick=()=>native?perform('importAudio'):pickFiles('audio/*',importFiles,true);
  $('#recordButton').onclick=()=>toast('独立K歌录音尚未接入，不会生成模拟录音');
  $('#start').onclick=()=>toast('人声分离模型尚未接入，未开始处理');
  listRows=saved.playlists||[{id:'1',name:'我的最爱',songs:[]}];
  renderLibrary();
  if(Array.isArray(saved.tabs))appRoot.querySelectorAll('[data-category]').forEach(tab=>tab.hidden=!saved.tabs.includes(tab.dataset.category));
  if(native)setTimeout(()=>perform('library'),500);else restoreFiles();
})();
