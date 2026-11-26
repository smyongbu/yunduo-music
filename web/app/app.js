const appRoot=document.getElementById("phoneApp");
const $=s=>appRoot.querySelector(s);
function uiIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.classList.add('ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '/app/ui-icons.svg#' + name);
  svg.append(use);
  return svg;
}
function setUiIcon(element, name) {
  const use = element.firstElementChild?.querySelector('use');
  if (use && use.getAttribute('href') === '/app/ui-icons.svg#' + name) return;
  element.replaceChildren(uiIcon(name));
}
let selected='',timer,progress=0,toastTimer,playing=false,playTimer,pickerPurpose='import',model='Kim Mel-Band RoFormer';

let activeMode='伴奏';
let libraryCategory='songs',sortAscending=false;
let collectionDetail=null,collectionView='grid';
let libraryScope='all';const playbackHistory=[];
const playlists=new Map([['我的最爱',['晚风经过','三人游','红豆']]]);
let musicRepeat=false;
let listenOnly=false;
let editMode=false;
const deletedSongs=new Set(),checkedSongs=new Set();
let visibleSongNames=[];
const trackVolumes={'伴奏':80,'原唱':80,'原曲':80};
const readySongs=new Set(['晚风经过']);
function toast(t){$('#toast').textContent=t;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,3500)}
// 仅在导航目标改变时播放；同一容器被复用时撤销上一次入场。
const navigationMotion = matchMedia('(prefers-reduced-motion: reduce)');
function enterScreen(element, x, y = 0) {
 if (!element.animate) return;
 for (const animation of element.getAnimations()) {
  if (animation.id === 'screen-entry') animation.cancel();
 }
 if (navigationMotion.matches) return;
 element.animate([
  {translate: x + 'px ' + y + 'px', opacity: .6},
  {translate: '0px 0px', opacity: 1}
 ], {id: 'screen-entry', duration: 240, easing: 'cubic-bezier(.22,.75,.18,1)'});
}

let currentPage;
function navigate(page){
 if(page==='home'&&listenOnly)page='music';
 closeVolumePopover();
 ['home','music','library','songs'].forEach(key=>$('#'+key+'Page').hidden=page!==key);
 if(page==='library')renderLibrary();
 if(page==='music')syncMusicPlayer();
 appRoot.querySelectorAll('[data-page]').forEach(b=>{if(b.dataset.page===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});
 if (currentPage && currentPage !== page) {
  const destination = $('#' + page + 'Page');
  if (page === 'songs' || currentPage === 'songs') enterScreen(destination, page === 'library' ? -18 : 18);
  else enterScreen(destination, 0, page === 'library' ? -12 : 22);
 }
 currentPage = page;
 $('main').scrollTo(0,0);
 $(page==='home'?'#singTitle':'#'+page+'Title').focus({preventScroll:true});
}
function stopPlayback(){playing=false;clearInterval(playTimer);setUiIcon($('#singPlay'), 'play');$('#singPlay').setAttribute('aria-label',listenOnly?'播放':'开始演唱');$('#singStatus').textContent='已暂停 · 播放界面演示'}
function updateSeek(){syncMusicPlayer();const v=Number($('#seek').value);updatePitch(v);$('.song-seek-card').style.setProperty('--song-progress',(v/222*100)+'%');$('#seek').setAttribute('aria-valuetext',String(Math.floor(v/60)).padStart(2,'0')+':'+String(v%60).padStart(2,'0')+' / 03:42');const lines=appRoot.querySelectorAll('.lyrics p');lines.forEach((line,i)=>line.classList.toggle('current',i===(2+Math.floor(v/8))%lines.length))}
$('#singPlay').onclick=()=>{if(playing)return stopPlayback();if(Number($('#seek').value)>=222){$('#seek').value=0;updateSeek()}playing=true;setUiIcon($('#singPlay'), 'pause');$('#singPlay').setAttribute('aria-label',listenOnly?'暂停':'暂停演唱');$('#singStatus').textContent=listenOnly?'播放中 · 音频为界面演示':'演唱中 · 播放与歌词为界面演示';playTimer=setInterval(()=>{$('#seek').value=Number($('#seek').value)+1;updateSeek();if(Number($('#seek').value)>=222){if(listenOnly&&musicRepeat){$('#seek').value=0;updateSeek()}else stopPlayback()}},1000)};
$('#seek').oninput=updateSeek;
function syncVolume(){
 $('#quickVolume').value=trackVolumes[activeMode];$('#quickVolume').setAttribute('aria-label',activeMode+'音量');$('#quickVolumeValue').textContent=trackVolumes[activeMode]+'%';
}
function closeVolumePopover(){
 $('#volumePopover').hidden=true;appRoot.querySelectorAll('[data-mode][aria-expanded]').forEach(b=>b.setAttribute('aria-expanded','false'));
}

appRoot.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{
 closeVolumePopover();activeMode=b.dataset.mode;syncVolume();
 $('#volumePopover').hidden=false;b.setAttribute('aria-expanded','true');
});
appRoot.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));
function reset(){clearInterval(timer);$('#work').hidden=true;$('#results').hidden=true;$('#intro').hidden=false;$('#action').hidden=!selected;$('#pick').disabled=false;$('#start').disabled=false;$('#workTitle').textContent='正在分离';$('#workDesc').textContent='正在将歌声与伴奏分开…';$('#cancel').textContent='取消分离';$('#source').classList.toggle('selected',!!selected);$('#song').textContent=selected||'把喜欢的歌，放进来';$('#meta').textContent=selected?(selected.startsWith('写给')?'WAV · 03:42 · 37.3 MB':'MP3 · 03:42 · 8.6 MB'):'导入一首歌曲，分离后就能开唱。';$('#pick').textContent=selected?'更换歌曲':'＋ 导入歌曲'}
function openPicker(purpose){pickerPurpose=purpose;$('#pickerTitle').textContent=purpose==='sing'?'选择演唱歌曲':'导入歌曲';appRoot.querySelectorAll('[data-song]').forEach(b=>b.hidden=purpose==='sing'&&!readySongs.has(b.dataset.song));openPhoneDialog($('#picker'))}
$('#pick').onclick=()=>openPicker('import');$('#close').onclick=()=>$('#picker').close();
function chooseSing(song){if(!playbackHistory.includes(song))playbackHistory.unshift(song);else{playbackHistory.splice(playbackHistory.indexOf(song),1);playbackHistory.unshift(song)}stopPlayback();$('#singTitle').textContent=song;$('#seek').value=0;updateSeek();$('#singStatus').textContent=listenOnly?'准备播放':'准备好了，就开始唱吧';navigate('home')}
appRoot.querySelectorAll('[data-song]').forEach(b=>b.onclick=()=>{$('#picker').close();if(pickerPurpose==='sing')chooseSing(b.dataset.song);else{selected=b.dataset.song;deletedSongs.delete(selected);reset()}});
function complete(){clearInterval(timer);readySongs.add(selected);renderLibrary();$('#work').hidden=true;$('#results').hidden=false;$('#intro').hidden=true;$('#action').hidden=true;$('#pick').disabled=false}
function run(){if(!selected)return;reset();$('#work').hidden=false;$('#intro').hidden=true;$('#action').hidden=true;$('#pick').disabled=true;progress=0;$('#percent').textContent='0%';$('.progress i').style.width='0%';timer=setInterval(()=>{progress+=5;$('#percent').textContent=progress+'%';$('.progress i').style.width=progress+'%';if(progress>=100)complete()},180)}
$('#start').onclick=run;$('#cancel').onclick=()=>{reset();toast('已取消，可重新开始')};$('#goSing').onclick=()=>chooseSing(selected);
appRoot.querySelectorAll('.wave').forEach((w,n)=>{for(let i=0;i<46;i++){let b=document.createElement('i');b.style.height=(7+Math.abs(Math.sin(i*1.7+n)*Math.cos(i*.27))*35)+'px';w.append(b)}});
appRoot.querySelectorAll('.play').forEach(b=>b.onclick=()=>toast('试听交互预览：'+b.dataset.track+'，尚未接入真实音频。'));
appRoot.querySelectorAll('.save').forEach(b=>b.onclick=()=>toast('保存交互预览：'+b.dataset.track+'，尚未生成真实文件。'));
function setPreviewState(state){appRoot.querySelectorAll('dialog[open]').forEach(d=>d.close());if(state==='home'||state==='library'){navigate(state);return}navigate('songs');selected=state==='empty'?'':'晚风经过';reset();if(state==='complete')complete();if(state==='processing')run();if(state==='error'){$('#work').hidden=false;$('#intro').hidden=true;$('#workTitle').textContent='这次没有分离成功';$('#percent').textContent='';$('.progress i').style.width='0';$('#workDesc').textContent='音频暂时无法处理，请重试或换一首歌曲。';$('#cancel').textContent='返回'}}
appRoot.addEventListener('preview-state',e=>setPreviewState(e.detail));
reset();

function renderLibrary(){
 const collectionMode=['album','artist','genre','playlist'].includes(libraryCategory)&&!editMode;
 $('#collectionToolbar').hidden=!collectionMode;$('#collectionList').hidden=!collectionMode||!!collectionDetail;$('#libraryList').hidden=collectionMode&&!collectionDetail;$('.library-heading').hidden=collectionMode&&!collectionDetail;$('#newPlaylist').hidden=libraryCategory!=='playlist'||!!collectionDetail||editMode;$('#collectionBack').hidden=!collectionDetail;$('#collectionHeading').textContent=collectionDetail||'';$('.view-switch').hidden=!!collectionDetail;
 if(collectionMode&&!collectionDetail){renderCollections();return}
 const query=$('#songSearch').value.trim().toLocaleLowerCase();
 let songs=Array.from(appRoot.querySelectorAll('[data-song]')).map(b=>b.dataset.song).filter(name=>!deletedSongs.has(name)&&name.toLocaleLowerCase().includes(query));
 if(libraryScope==='history')songs=playbackHistory.filter(name=>songs.includes(name));else if(libraryScope==='recent')songs.reverse();
 if(sortAscending)songs.sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const visible=libraryCategory==='ready'?songs.filter(name=>readySongs.has(name)):collectionMode&&collectionDetail?songs.filter(name=>libraryCategory==='playlist'?(playlists.get(collectionDetail)||[]).includes(name):getSongMeta(name)[libraryCategory]===collectionDetail):songs;visibleSongNames=visible;
 $('#songCount').textContent=visible.length+' 首';$('#libraryEmpty').hidden=!!visible.length;$('#libraryList').replaceChildren();
 $('#libraryEmpty h2').textContent='没有找到这首歌';
 $('#libraryEmpty p').textContent=listenOnly?'试试其他歌曲名称。':'换个关键词，或到歌曲页导入。';
 $('#libraryImport').hidden=listenOnly;
 let previousGroup='';
 if(!collectionDetail&&(libraryCategory==='album'||libraryCategory==='artist'))visible.sort((a,b)=>getSongMeta(a)[libraryCategory].localeCompare(getSongMeta(b)[libraryCategory],'zh-CN'));
 visible.forEach((name,index)=>{
 if(!collectionDetail&&(libraryCategory==='album'||libraryCategory==='artist')){const group=getSongMeta(name)[libraryCategory];if(group!==previousGroup){const heading=document.createElement('h2');heading.className='library-group-title';heading.textContent=group;$('#libraryList').append(heading);previousGroup=group}}
  const ready=readySongs.has(name),row=document.createElement('article');row.className='library-song';
  if(editMode){const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.className='song-check';checkbox.checked=checkedSongs.has(name);checkbox.setAttribute('aria-label','选择 '+name);checkbox.onchange=()=>{if(checkbox.checked)checkedSongs.add(name);else checkedSongs.delete(name);updateBatchToolbar()};row.append(checkbox)}
  const head=document.createElement('div');head.className='library-song-head';
  const cover=document.createElement('span');cover.className='mini-cover';setUiIcon(cover, 'note');cover.dataset.art=String(index%5);cover.setAttribute('aria-hidden','true');
  const info=document.createElement('div');info.className='library-info';const title=document.createElement('h3');title.textContent=name;title.title=name;
  const metadata=Array.from(appRoot.querySelectorAll('[data-song]')).find(item=>item.dataset.song===name)?.dataset||{};
  const meta=document.createElement('p');meta.textContent=[metadata.artist||'未知歌手',metadata.album||'未知专辑',metadata.duration||'--:--'].join(' · ');info.append(title,meta);head.append(cover,info);row.append(head);
  const button=document.createElement('button');button.className='library-primary-action'+(!listenOnly&&!ready?' needs-separation':'');button.textContent=listenOnly?'播放':(ready?'K歌':'分离');button.setAttribute('aria-label',button.textContent+' '+name);
  button.onclick=()=>{
   if(!listenOnly&&!ready){if($('#pick').disabled){navigate('songs');toast('已有歌曲正在分离，请完成或取消后再操作');return}selected=name;navigate('songs');run();return}
   chooseSing(name);if(listenOnly)$('#singPlay').click();
  };
  head.tabIndex=0;head.setAttribute('role','button');head.setAttribute('aria-label','播放 '+name);const playRow=()=>{chooseSing(name);$('#singPlay').click();navigate('library');syncMiniPlayer()};head.onclick=playRow;head.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();playRow()}};
 if(!editMode){setUiIcon(button, 'more');button.className='song-more';button.setAttribute('aria-label','歌曲操作 '+name);button.onclick=()=>{actionSong=name;$('#songActionTitle').textContent=name;$('#songActionSing').textContent=readySongs.has(name)?'开始 K 歌':'分离伴奏';$('#songActionSing').hidden=listenOnly;openPhoneDialog($('#songActions'))};row.append(button)}
  $('#libraryList').append(row);
 });
 updateBatchToolbar();
}

$('#librarySettingsButton').onclick=()=>{$('#karaokeMode').checked=!listenOnly&&!editMode;$('#editMode').checked=editMode;$('#listenOnly').checked=listenOnly;openPhoneDialog($('#displaySettings'))};
$('#closeDisplaySettings').onclick=()=>$('#displaySettings').close();
$('#saveDisplaySettings').onclick=()=>{checkedSongs.clear();editMode=$('#editMode').checked;appRoot.classList.toggle('edit-mode',editMode);listenOnly=$('#listenOnly').checked;appRoot.classList.toggle('listen-only',listenOnly);applyPlayerMode();if(listenOnly&&recording)$('#recordButton').click();renderLibrary();$('#displaySettings').close();toast('已更新选歌设置')};
$('#songSearch').oninput=renderLibrary;
$('#libraryImport').onclick=()=>navigate('songs');

// 在手机内部建立模态层，避免浏览器顶层 dialog 脱离缩放容器。
function openPhoneDialog(dialog){
 if(dialog.open)return;
 let layer=dialog.parentElement;
 if(!layer.classList.contains('phone-dialog-layer')){
  layer=document.createElement('div');layer.className='phone-dialog-layer';layer.hidden=true;
  appRoot.append(layer);layer.append(dialog);
  layer.addEventListener('click',e=>{if(e.target===layer)dialog.close()});
  dialog.addEventListener('close',()=>{
   if(dialog.open)return;
   layer.inert=true;layer.hidden=true;
   appRoot.querySelectorAll(':scope > [data-dialog-inert]').forEach(el=>{el.inert=false;el.removeAttribute('data-dialog-inert')});
   dialog._returnFocus?.focus();
  });
  dialog.addEventListener('keydown',e=>{
   if(e.key==='Escape'){e.preventDefault();if(dialog.id==='musicTools'&&dialog.classList.contains('settings-page')&&dialog.dataset.title!=='设置')dialog.querySelector('#toolClose').click();else dialog.close();return}
   if(e.key!=='Tab')return;
   const items=[...dialog.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(el=>!el.disabled&&el.getClientRects().length);
   const first=items[0],last=items.at(-1);
   if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus()}
   else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
  });
 }
 dialog._returnFocus=document.activeElement;
 appRoot.querySelectorAll(':scope > *').forEach(el=>{if(el!==layer&&!el.inert){el.inert=true;el.dataset.dialogInert=''}});
 layer.inert=false;layer.hidden=false;dialog.setAttribute('aria-modal','true');dialog.show();
 dialog.querySelector('button,input,select,textarea')?.focus();
}




$('#quickVolume').oninput=e=>{trackVolumes[activeMode]=Number(e.target.value);syncVolume()};
document.addEventListener('pointerdown',e=>{if(!$('#volumePopover').contains(e.target)&&!e.target.closest('[data-mode]'))closeVolumePopover()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#volumePopover').hidden){closeVolumePopover();Array.from(appRoot.querySelectorAll('[data-mode]')).find(b=>b.dataset.mode===activeMode)?.focus()}});

let recording=false;
$('#recordButton').onclick=()=>{
 closeVolumePopover();recording=!recording;
 $('#recordButton').setAttribute('aria-pressed',String(recording));
 $('#recordButton').setAttribute('aria-label',recording?'停止录音演示':'开始录音演示');
 $('#recordButton').textContent=recording?'停止录音':'录音';
 toast(recording?'录音状态演示：尚未调用麦克风。':'录音演示已停止，未生成音频文件。');
};

function updatePitch(seconds){
 const levels=[50,38,38,24,38,50,38];
 const points=[];
 for(let i=0;i<13;i++){const x=8+i*16;const note=Math.min(6,Math.floor((x-8)/45));const y=levels[note]+Math.sin(i*1.4+seconds*.6)*3;points.push([x,y])}
 $('#pitchTrace').setAttribute('d',points.map((p,i)=>(i?'L':'M')+p.join(' ')).join(''));
 const last=points[points.length-1];$('#pitchDot').setAttribute('cx',last[0]);$('#pitchDot').setAttribute('cy',last[1]);
}

function applyPlayerMode(){
 closeVolumePopover();
 const nav=appRoot.querySelector('[data-page="home"]');nav.replaceChildren(uiIcon(listenOnly ? 'play' : 'mic'), listenOnly ? '播放' : 'K歌');
 appRoot.querySelector('[data-page="songs"]').hidden=listenOnly;
 $('#homePage').setAttribute('aria-label','K歌');
 $('.now-song-info p').textContent='示例歌曲';
 $('#singStatus').textContent=playing?(listenOnly?'播放中 · 音频为界面演示':'演唱中 · 播放与歌词为界面演示'):'已暂停 · 播放界面演示';
 $('#singPlay').setAttribute('aria-label',playing?(listenOnly?'暂停':'暂停演唱'):(listenOnly?'播放':'开始演唱'));

}
function skipPlayerSong(step){
 const names=Array.from(appRoot.querySelectorAll('[data-song]')).map(b=>b.dataset.song).filter(name=>!deletedSongs.has(name));
 if(!names.length){toast('没有可播放的歌曲');return}
 const index=Math.max(0,names.indexOf($('#singTitle').textContent));chooseSing(names[(index+step+names.length)%names.length]);$('#singPlay').click();
}
$('#previousSong').onclick=()=>skipPlayerSong(-1);$('#nextSong').onclick=()=>skipPlayerSong(1);
$('#playerVolume').oninput=e=>$('#playerVolumeValue').textContent=e.target.value+'%';

function closeSongSearch(){
 $('#songSearchBox').hidden=true;$('#toggleSearch').setAttribute('aria-expanded','false');$('#songSearch').value='';renderLibrary();$('#toggleSearch').focus();
}
$('#toggleSearch').onclick=()=>{
 if(!$('#songSearchBox').hidden){closeSongSearch();return}
 $('#songSearchBox').hidden=false;$('#toggleSearch').setAttribute('aria-expanded','true');$('#songSearch').focus();
};
$('#songSearch').addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();closeSongSearch()}});

function updateBatchToolbar(){
 $('#batchToolbar').hidden=!editMode;
 const count=visibleSongNames.filter(name=>checkedSongs.has(name)).length;
 $('#selectAllSongs').checked=visibleSongNames.length>0&&count===visibleSongNames.length;
 $('#selectAllSongs').indeterminate=count>0&&count<visibleSongNames.length;
 $('#selectAllSongs').disabled=!visibleSongNames.length;
 $('#deleteSongs').disabled=!checkedSongs.size;$('#deleteSongs').textContent='删除（'+checkedSongs.size+'）';
}
$('#selectAllSongs').onchange=e=>{visibleSongNames.forEach(name=>{if(e.target.checked)checkedSongs.add(name);else checkedSongs.delete(name)});renderLibrary()};
$('#deleteSongs').onclick=()=>{if(!checkedSongs.size)return;$('#deleteSummary').textContent='删除选中的 '+checkedSongs.size+' 首歌曲？仅移除预览条目，不删除真实文件。';openPhoneDialog($('#deleteConfirm'))};
$('#cancelDelete').onclick=()=>$('#deleteConfirm').close();
$('#confirmDelete').onclick=()=>{
 if($('#pick').disabled&&checkedSongs.has(selected)){toast('选中歌曲正在分离，请先取消或等待完成');$('#deleteConfirm').close();return}
 const count=checkedSongs.size;
 if(checkedSongs.has($('#singTitle').textContent)){stopPlayback();$('#singTitle').textContent='尚未选择歌曲';$('#seek').value=0;updateSeek()}
 checkedSongs.forEach(name=>{deletedSongs.add(name);readySongs.delete(name)});
 if(checkedSongs.has(selected)){selected='';reset()}
 checkedSongs.clear();$('#deleteConfirm').close();renderLibrary();toast('已删除 '+count+' 首示例歌曲');
};

// 列表与迷你播放器共用现有播放状态。
function getSongMeta(name){const d=Array.from(appRoot.querySelectorAll('[data-song]')).find(b=>b.dataset.song===name)?.dataset;return {artist:d?.artist||'未知歌手',album:d?.album||'未知专辑',genre:d?.genre||'华语流行'}}
function syncMiniPlayer(){syncMusicPlayer();const name=$('#singTitle').textContent;$('#miniTitle').textContent=name;const meta=getSongMeta(name);$('#miniMeta').textContent=meta.artist+' · '+meta.album;setUiIcon($('#miniPlay'), playing ? 'pause' : 'play');$('#miniPlay').setAttribute('aria-label',playing?'暂停':'播放')}
const originalPlay=$('#singPlay').onclick;$('#singPlay').onclick=()=>{originalPlay();syncMiniPlayer()};
new MutationObserver(syncMiniPlayer).observe($('#singTitle'),{childList:true,subtree:true,characterData:true});
new MutationObserver(syncMiniPlayer).observe($('#singPlay'),{childList:true});
$('#miniPlay').onclick=()=>$('#singPlay').click();
$('#miniOpen').onclick=()=>navigate('home');
$('#miniNext').onclick=()=>{skipPlayerSong(1);navigate('library');syncMiniPlayer()};
$('#libraryMenu').onclick=openLibraryDrawer;
$('#shuffleSongs').onclick=()=>{if(!visibleSongNames.length)return toast('当前列表没有歌曲');chooseSing(visibleSongNames[Math.floor(Math.random()*visibleSongNames.length)]);$('#singPlay').click();navigate('library');syncMiniPlayer()};
appRoot.querySelectorAll('[data-category]').forEach(b=>b.onclick=()=>{libraryScope='all';$('#scopeTitle').hidden=true;libraryCategory=b.dataset.category;collectionDetail=null;$('#songSearch').value='';b.scrollIntoView({block:'nearest',inline:'nearest'});appRoot.querySelectorAll('[data-category]').forEach(t=>t.setAttribute('aria-selected',String(t===b)));renderLibrary()});
let actionSong='';
const actions=document.createElement('dialog');actions.id='songActions';actions.setAttribute('aria-labelledby','songActionTitle');actions.innerHTML='<div class="row"><h2 id="songActionTitle"></h2><button id="closeSongActions" class="close" aria-label="关闭歌曲操作"><svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/app/ui-icons.svg#close"></use></svg></button></div><button id="songActionPlay" class="song-option">播放原曲</button><button id="songActionSing" class="song-option">开始 K 歌</button>';
appRoot.append(actions);
$('#closeSongActions').onclick=()=>actions.close();
$('#songActionPlay').onclick=()=>{actions.close();chooseSing(actionSong);$('#singPlay').click();navigate('library');syncMiniPlayer()};
$('#songActionSing').onclick=()=>{actions.close();if(readySongs.has(actionSong))chooseSing(actionSong);else{if($('#pick').disabled)return toast('请先完成或取消当前分离任务');selected=actionSong;navigate('songs');run()}};
const demoSongs=[['三人游','方大同','橙月'],['多远都要在一起','G.E.M.邓紫棋','新的心跳'],['最后一页','江语晨','恋习'],['红豆','方大同','Timeless 可啦思刻'],['年少有为','李荣浩','耳朵'],['富士山下','陈奕迅','What’s Going On…'],['不过人间','海来阿木','不过人间'],['星河追梦','示例歌手','星河']];
demoSongs.forEach(([name,artist,album])=>{const b=document.createElement('button');b.className='song-option';b.dataset.song=name;b.dataset.artist=artist;b.dataset.album=album;b.dataset.duration='03:42';b.textContent=name+' · '+artist;b.onclick=()=>{$('#picker').close();selected=name;deletedSongs.delete(name);reset()};$('#picker').append(b)});
syncMiniPlayer();navigate('library');

function renderCollections(){
 const query=$('#songSearch').value.trim().toLocaleLowerCase();
 const names=Array.from(appRoot.querySelectorAll('[data-song]')).map(b=>b.dataset.song).filter(name=>!deletedSongs.has(name));
 const groups=new Map();
 if(libraryCategory==='playlist')playlists.forEach((songs,title)=>groups.set(title,songs.filter(name=>names.includes(name))));
 else names.forEach(name=>{const title=getSongMeta(name)[libraryCategory];if(!groups.has(title))groups.set(title,[]);groups.get(title).push(name)});
 const entries=Array.from(groups).filter(([title])=>title.toLocaleLowerCase().includes(query));
 if(sortAscending)entries.sort((a,b)=>a[0].localeCompare(b[0],'zh-CN'));
 $('#collectionHeading').textContent=entries.length+' '+({album:'张专辑',artist:'位歌手',genre:'种流派',playlist:'个歌单'}[libraryCategory]);
 $('#collectionList').className='collection-list '+collectionView;$('#collectionList').replaceChildren();
 $('#libraryEmpty').hidden=entries.length>0;$('#libraryEmpty h2').textContent='暂无匹配内容';$('#libraryEmpty p').textContent='试试其他关键词。';$('#libraryImport').hidden=true;$('#batchToolbar').hidden=true;
 entries.forEach(([title,songs],index)=>{
  const tile=document.createElement('button');tile.className='collection-tile';tile.setAttribute('aria-label','打开 '+title);
  const art=document.createElement('span');art.className='collection-art art-'+index%5;art.setAttribute('aria-hidden','true');
  const record=document.createElement('span');record.className='flat-record';art.append(record);
  const caption=document.createElement('span');caption.className='collection-caption';
  const heading=document.createElement('strong');heading.textContent=title;
  const meta=document.createElement('small');meta.textContent=songs.length+' 首'+(libraryCategory==='album'&&songs.length?' · '+getSongMeta(songs[0]).artist:'');
  caption.append(heading,meta);tile.append(art,caption);
  tile.onclick=()=>{collectionDetail=title;$('#songSearch').value='';renderLibrary();$('#collectionBack').focus()};$('#collectionList').append(tile);
 });
}
$('#collectionBack').onclick=()=>{collectionDetail=null;$('#songSearch').value='';renderLibrary()};
$('#gridView').onclick=()=>{collectionView='grid';$('#gridView').setAttribute('aria-pressed','true');$('#listView').setAttribute('aria-pressed','false');renderLibrary()};
$('#listView').onclick=()=>{collectionView='list';$('#gridView').setAttribute('aria-pressed','false');$('#listView').setAttribute('aria-pressed','true');renderLibrary()};
$('#backToLibrary').onclick=()=>navigate('library');
const playlistDialog=document.createElement('dialog');playlistDialog.id='playlistDialog';playlistDialog.setAttribute('aria-labelledby','playlistTitle');
playlistDialog.innerHTML='<div class="row"><h2 id="playlistTitle">新建歌单</h2><button class="close" id="closePlaylist" aria-label="关闭新建歌单"><svg class="ui-icon" aria-hidden="true" focusable="false"><use href="/app/ui-icons.svg#close"></use></svg></button></div><label class="playlist-name">歌单名称<input id="playlistName" maxlength="30" autocomplete="off"></label><p id="playlistError" role="status"></p><button class="primary" id="createPlaylist">创建</button>';
appRoot.append(playlistDialog);
setUiIcon($('#newPlaylist'), 'playlist-add');
const newPlaylistLabel=document.createElement('span');
newPlaylistLabel.textContent='新建歌单';
$('#newPlaylist').append(newPlaylistLabel);
$('#newPlaylist').onclick=()=>{$('#playlistName').value='';$('#playlistError').textContent='';openPhoneDialog(playlistDialog);$('#playlistName').focus()};
$('#closePlaylist').onclick=()=>playlistDialog.close();
$('#createPlaylist').onclick=()=>{const name=$('#playlistName').value.trim();if(!name||playlists.has(name)){$('#playlistError').textContent=name?'已存在同名歌单':'请输入歌单名称';return}playlists.set(name,[]);playlistDialog.close();renderLibrary();toast('已创建歌单 · 刷新恢复示例')};
const favorite=document.createElement('button');favorite.className='song-option';favorite.textContent='加入我的最爱';favorite.onclick=()=>{const items=playlists.get('我的最爱');if(!items.includes(actionSong))items.push(actionSong);actions.close();toast('已加入我的最爱');renderLibrary()};actions.append(favorite);
Array.from(appRoot.querySelectorAll('[data-song]')).forEach((b,i)=>b.dataset.genre=i%3===0?'节奏布鲁斯':'华语流行');
renderLibrary();

function closeLibraryDrawer(){
 $('#libraryDrawer').inert=true;$('#libraryDrawer').hidden=true;$('#drawerBackdrop').hidden=true;
 $('main').inert=false;$('#miniPlayer').inert=false;
 $('#libraryMenu').setAttribute('aria-expanded','false');$('#libraryMenu').focus({preventScroll:true});
}
function openLibraryDrawer(){
 $('#drawerSong').textContent=$('#singTitle').textContent;
 $('#drawerSongStatus').textContent=playing?'正在播放':'当前歌曲';
 $('#libraryDrawer').inert=false;$('#libraryDrawer').hidden=false;$('#drawerBackdrop').hidden=false;
 $('main').inert=true;$('#miniPlayer').inert=true;
 $('#libraryMenu').setAttribute('aria-expanded','true');$('#drawerClose').focus({preventScroll:true});
}
$('#drawerClose').onclick=closeLibraryDrawer;
$('#drawerBackdrop').onclick=closeLibraryDrawer;
$('#drawerCurrent').onclick=()=>{closeLibraryDrawer();navigate('home')};
appRoot.querySelectorAll('[data-drawer]').forEach(button=>button.onclick=()=>{
 const action=button.dataset.drawer;closeLibraryDrawer();
 if(action==='settings'){$('#librarySettingsButton').click();return}
 if(action==='exit'){stopPlayback();syncMiniPlayer();toast('已停止播放并退出菜单');return}
 libraryScope=action;libraryCategory='songs';collectionDetail=null;$('#songSearch').value='';
 appRoot.querySelectorAll('[data-category]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.category==='songs')));
 $('#scopeTitle').hidden=action==='all';$('#scopeTitle').textContent=action==='history'?'播放历史':'最近新增';
 navigate('library');
 if(action==='history'&&!playbackHistory.length){$('#libraryEmpty h2').textContent='还没有播放记录';$('#libraryEmpty p').textContent='播放歌曲后，会出现在这里。';$('#libraryImport').hidden=true}
});
$('#libraryDrawer').addEventListener('keydown',e=>{
 if(e.key==='Escape'){e.preventDefault();closeLibraryDrawer()}
 if(e.key==='Tab'){const buttons=Array.from($('#libraryDrawer').querySelectorAll('button'));const first=buttons[0],last=buttons[buttons.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}
});

function setKaraokeMode(enable){
 listenOnly=!enable;editMode=false;checkedSongs.clear();
 appRoot.classList.toggle('listen-only',listenOnly);appRoot.classList.remove('edit-mode');
 $('#karaokeMode').checked=enable;$('#listenOnly').checked=!enable;$('#editMode').checked=false;

 applyPlayerMode();

 if(listenOnly&&recording)$('#recordButton').click();
 renderLibrary();
};

function syncMusicPlayer(){
 const title=$('#singTitle').textContent,meta=getSongMeta(title),seconds=Number($('#seek').value);
 $('#musicTitle').textContent=title;$('#musicArtist').textContent=meta.artist;$('#musicAlbum').textContent=meta.album;
 $('#musicSeek').value=seconds;$('#musicSeek').setAttribute('aria-valuetext',String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')+' / 03:42');
 $('#musicElapsed').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
 setUiIcon($('#musicPlay'), playing ? 'pause' : 'play');$('#musicPlay').setAttribute('aria-label',playing?'暂停':'播放');
}
$('#musicBack').onclick=()=>navigate('library');
$('#musicPlay').onclick=()=>{$('#singPlay').click();syncMusicPlayer()};
$('#musicPrevious').onclick=()=>skipPlayerSong(-1);
$('#musicNext').onclick=()=>skipPlayerSong(1);
$('#musicSeek').oninput=e=>{$('#seek').value=e.target.value;updateSeek()};
$('#musicVolume').oninput=e=>{trackVolumes['原曲']=Number(e.target.value);$('#musicVolumeValue').textContent=e.target.value+'%'};

$('#musicRepeat').onclick=()=>{musicRepeat=!musicRepeat;$('#musicRepeat').setAttribute('aria-pressed',String(musicRepeat));toast(musicRepeat?'已开启单曲循环':'已关闭单曲循环')};
$('#musicQueue').onclick=()=>navigate('library');
$('#musicMore').onclick=()=>{const volume=$('.music-volume');volume.hidden=!volume.hidden;$('#musicMore').setAttribute('aria-expanded',String(!volume.hidden))};
$('.music-volume').hidden=true;
