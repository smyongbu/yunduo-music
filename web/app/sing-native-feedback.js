import { drawKaraokeChart, mountKaraokeFeedback, referenceNotes } from './sing-chart.js';
import { vocalEnvelope } from './sing-rhythm.js';
import { mountStageControls } from './sing-controls.js';
import { vocalPresets } from './sing-comparison.js';

export function setupNativeFeedback({page, panel, request, perform, notify}) {
  const view = mountKaraokeFeedback(panel);
  const canvas = view.querySelector('canvas');
  const singer = view.querySelector('.reference bdi');
  const status = view.querySelector('output');
  const {tune,retry,settings}=mountStageControls(page);
  const listen=settings.querySelector('[type=checkbox]');
  const room=settings.querySelector('[type=range]');
  const presets=[...settings.querySelectorAll('[data-preset]')];
  const volumePopover=page.querySelector('#volumePopover');
  let tone=localStorage.getItem('sing-tone');
  if(!Object.hasOwn(vocalPresets,tone))tone='natural';
  room.value=localStorage.getItem('sing-reverb')??vocalPresets[tone].room;
  function sendMonitorSettings() {
    for(const preset of presets)preset.setAttribute('aria-pressed',String(preset.dataset.preset===tone));
    settings.querySelector('output').textContent=room.value+'%';
    void perform('karaokeMonitor',{preset:tone,reverb:Number(room.value)/100,enabled:listen.checked});
  }
  function closeTune() {
    settings.hidden=true;
    tune.setAttribute('aria-expanded','false');
  }
  tune.onclick=()=>{
    settings.hidden=!settings.hidden;
    tune.setAttribute('aria-expanded',String(!settings.hidden));
    if(!settings.hidden){
      volumePopover.hidden=true;
      settings.querySelector('[aria-pressed=true]').focus();
    }
  };
  page.querySelector('[data-mode="原唱"]').addEventListener('click',closeTune);
  retry.onclick=()=>perform('karaokeRestart');
  for(const preset of presets)preset.onclick=()=>{
    tone=preset.dataset.preset;
    room.value=vocalPresets[tone].room;
    localStorage.setItem('sing-tone',tone);
    localStorage.setItem('sing-reverb',room.value);
    sendMonitorSettings();
  };
  room.oninput=()=>{
    localStorage.setItem('sing-reverb',room.value);
    sendMonitorSettings();
  };
  listen.onchange=()=>{
    sendMonitorSettings();
    if(listen.checked&&!recording)notify('戴上耳机，开始录音后可听到处理后的人声');
  };

  let position = 0;
  let revision;
  let pitchStyle = localStorage.getItem('karaoke-pitch-style') || 'bars';
  let reference = null, notes = [], rhythm = [], voice = [];
  let recording = false;
  sendMonitorSettings();
  function draw() {
    if (page.hidden || view.hidden) return;
    drawKaraokeChart(canvas, {
      pos: position, reference, notes, rhythm, voice, pitchStyle,
      activePitch: recording && voice[Math.round(position / .05)]?.[0],
    });
  }
  new ResizeObserver(draw).observe(canvas);

  async function loadAnalysis(nextRevision) {
    revision = nextRevision;
    reference = null;
    notes = [];
    rhythm = [];
    try {
      const data = await request('karaokeAnalysis', {revision:nextRevision});
      if (revision !== nextRevision) return;
      const hop=data.hop;
      const samples = Array(Math.ceil(data.rms.length*.05/hop)).fill(0);
      for(const [time,hz] of data.pitches)samples[Math.round(time/hop)]=hz;
      reference = data.pitches.length ? {hop,samples} : null;
      notes = reference ? referenceNotes(reference.samples,reference.hop) : [];
      rhythm = vocalEnvelope(data.rms,.05,reference);
      draw();
    } catch {
      // 新曲或准备阶段更新时，下一次原生状态会带来新的版本。
    }
  }

  function update(data, playPosition) {
    const session = data.karaoke || {};
    const active = Boolean(data.song?.sourceSongId) && !data.song?.recordingId;
    view.hidden = tune.hidden = retry.hidden = !active;
    panel.hidden = true;
    if (!active) {closeTune();return}
    recording = ['starting','recording'].includes(session.status);
    retry.disabled = recording;
    position = playPosition;
    voice = [];
    for (const [time, hz] of session.pitches || []) voice[Math.round(time / .05)] = [hz];
    singer.textContent = data.song.artist && data.song.artist !== '<unknown>' ? data.song.artist : '原唱';
    const score = String(session.songId)===String(data.song.sourceSongId) ? session.noteScore : null;
    const message = session.referenceStatus || (score?.visited
      ? '已唱音准 '+Math.round(score.hits*100/score.visited)+'%'
      : recording ? '跟唱中' : session.referenceEngine==='本地备用音高' ? session.referenceEngine : '等待跟唱');
    if (status.textContent !== message) status.textContent = message;
    if (session.analysisRevision !== revision) void loadAnalysis(session.analysisRevision);
    draw();
  }

  return {update,setPitchStyle(value){pitchStyle=value;draw()}};
}
