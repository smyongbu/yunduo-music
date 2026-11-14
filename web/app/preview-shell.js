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
