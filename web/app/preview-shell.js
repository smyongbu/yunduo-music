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
  bar.setAttribute('aria-label','安卓状态栏预览');
  const time=document.createElement('span');
  time.textContent='9:41';
  const indicators=document.createElement('span');
  indicators.className='status-indicators';
  indicators.textContent='▂▄▆  Wi-Fi  100%';
  const battery=document.createElement('span');
  battery.className='status-battery';
  battery.setAttribute('aria-hidden','true');
  bar.append(time,indicators,battery);
  app.before(bar);
});

document.addEventListener('DOMContentLoaded',()=>{
  const guide=document.querySelector('.preview-guide');
  if(!guide)return;
  // 独立预览用此链接进入开发页，开发页自身无需重复入口。
  guide.querySelector('a[href="http://127.0.0.1:17897/"]')?.closest('p')?.remove();
  const correction=document.createElement('button');
  correction.type='button';
  correction.textContent='歌曲修音';
  correction.onclick=()=>window.dispatchEvent(new CustomEvent('karaoke-dev-test',{detail:'recording-correction'}));
  guide.querySelector('[data-state="empty"]').after(correction);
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
  openSettings.setAttribute('aria-haspopup', 'dialog');
  settingsEntry.append(openSettings);
  navigation.before(settingsEntry);

  const settings = document.createElement('dialog');
  settings.className = 'preview-settings-dialog';
  settings.setAttribute('aria-labelledby', 'previewSettingsTitle');
  const title = document.createElement('h2');
  title.id = 'previewSettingsTitle';
  title.textContent = '预览设置';
  const footer = document.createElement('form');
  footer.method = 'dialog';
  footer.className = 'size-switch preview-settings-footer';
  const done = document.createElement('button');
  done.textContent = '完成';
  done.autofocus = true;
  footer.append(done);
  settings.append(title, themeControls, ratioLabel, ratios, mode, navigation, footer);
  guide.append(settings);
  openSettings.onclick = () => settings.showModal();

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
  section.append(heading,actions);guide.append(section);
});
