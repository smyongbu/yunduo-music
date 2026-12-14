/* 仅开发外壳加载，与手机内应用主题独立。 */
(() => {
  const key='karaoke-preview-dark';
  let stored=null;try{stored=localStorage.getItem(key)}catch{}
  const media=matchMedia('(prefers-color-scheme: dark)');
  const apply=dark=>{document.documentElement.dataset.previewTheme=dark?'dark':'light';const control=document.getElementById('previewDarkMode');if(control)control.checked=dark};
  apply(stored===null?media.matches:stored==='true');
  document.addEventListener('DOMContentLoaded',()=>{const control=document.getElementById('previewDarkMode');apply(document.documentElement.dataset.previewTheme==='dark');control.addEventListener('change',()=>{apply(control.checked);stored=String(control.checked);try{localStorage.setItem(key,stored)}catch{}})});
  media.addEventListener('change',e=>{if(stored===null)apply(e.matches)});
})();

document.addEventListener('DOMContentLoaded',()=>{
  const app=document.getElementById('phoneApp');
  if(!app)return;
  const bar=document.createElement('div');
  bar.className='android-status-bar';
  bar.setAttribute('role','img');
  bar.setAttribute('aria-label','手机状态栏示例，23:51，双卡 5G、Wi-Fi，电量 84%');
  app.before(bar);

  const select=document.getElementById('gestureColor');
  if(!select)return;
  const key='karaoke-preview-follow-gesture';
  select.prepend(new Option('跟随页面','auto'));
  let follow=true;
  try{follow=localStorage.getItem(key)!=='false'}catch{}
  if(follow)select.value='auto';
  function updateGestureMode(event){
    const auto=select.value==='auto';
    if(auto)event?.stopImmediatePropagation();
    document.documentElement.toggleAttribute('data-follow-gesture',auto);
    if(event)try{localStorage.setItem(key,String(auto))}catch{}
  }
  select.addEventListener('input',updateGestureMode,true);
  select.addEventListener('change',updateGestureMode,true);
  updateGestureMode();
});

document.addEventListener('DOMContentLoaded',()=>{
  const guide=document.querySelector('.preview-guide');
  if(!guide)return;
  // 独立预览用此链接进入开发页，开发页自身无需重复入口。
  guide.querySelector('a[href="http://127.0.0.1:17897/"]')?.closest('p')?.remove();
  // 外壳仍复用历史预览页面，正式开发页没有演示导入页。
  guide.querySelector('[data-state="empty"]')?.remove();
  const correction=document.createElement('button');
  correction.type='button';
  correction.textContent='歌曲修音';
  correction.onclick=()=>window.dispatchEvent(new CustomEvent('karaoke-dev-test',{detail:'recording-correction'}));
  guide.querySelector('[data-state="library"]').after(correction);
  const ratioLabel = guide.querySelector('.screen-ratio');
  const navigation = ratioLabel.previousElementSibling;
  const ratios = guide.querySelector('.ratios');
  const mode = guide.querySelector('.preview-mode');
  const themeControls = guide.querySelector('.preview-theme-controls');
  const settingsEntry = document.createElement('div');
  settingsEntry.className = 'size-switch preview-settings-entry';
  const openSettings = document.createElement('button');
  openSettings.type = 'button';
  openSettings.textContent = '预览设置';
  openSettings.className = 'preview-settings-toggle';
  openSettings.setAttribute('aria-expanded', 'false');
  openSettings.setAttribute('aria-controls', 'previewSettings');
  settingsEntry.append(openSettings);
  navigation.before(settingsEntry);

  const settings = document.createElement('div');
  settings.id = 'previewSettings';
  settings.className = 'preview-settings-dropdown';
  settings.hidden = true;
  settings.append(themeControls, ratioLabel, ratios, mode, navigation);
  settingsEntry.after(settings);

  const setExpanded = expanded => {
    settings.hidden = !expanded;
    openSettings.setAttribute('aria-expanded', String(expanded));
  };
  openSettings.onclick = () => setExpanded(settings.hidden);
  guide.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || settings.hidden) return;
    if (event.target !== openSettings && !settings.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    setExpanded(false);
    openSettings.focus();
  });

  const section=document.createElement('section');
  section.className='dev-test-panel';
  const heading=document.createElement('h2');heading.textContent='功能测试';
  const actions=document.createElement('div');actions.className='size-switch';
  [['通知栏预览','notification']].forEach(([title,kind])=>{
    const button=document.createElement('button');button.type='button';button.textContent=title;
    button.onclick=()=>window.dispatchEvent(new CustomEvent('karaoke-dev-test',{detail:kind}));
    actions.append(button);
  });
  for (const [name, title] of [['pitch-comparison','音准线对比'],['waveform-comparison','节奏波形对比']]) {
    const comparison=document.querySelector('meta[name="'+name+'"]');
    if(!comparison)continue;
    const button=document.createElement('button');
    button.type='button';button.textContent=title;
    button.onclick=()=>window.open(comparison.content,'_blank','noopener');
    actions.append(button);
  }
  const desktopCorrection = document.createElement('button');
  desktopCorrection.type = 'button';
  desktopCorrection.textContent = '电脑修音';
  desktopCorrection.onclick = () => window.open('/pitch-lab', '_blank', 'noopener');
  actions.append(desktopCorrection);
  const test=document.createElement('button');
  test.type='button';test.id='previewRecordTest';
  function setTest(on){
    test.setAttribute('aria-pressed',String(on));
    test.textContent='模拟录音：'+(on?'开':'关');
  }
  setTest(sessionStorage.getItem('preview-record-test')!=='off');
  test.onclick=()=>{
    const on=test.getAttribute('aria-pressed')!=='true';
    setTest(on);
    sessionStorage.setItem('preview-record-test',on?'on':'off');
    test.dispatchEvent(new Event('change',{bubbles:true}));
  };
  actions.append(test);
  section.append(heading,actions);guide.append(section);
});
