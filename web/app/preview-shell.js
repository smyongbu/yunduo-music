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
