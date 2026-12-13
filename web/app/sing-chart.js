import { liveRhythmLevel } from './sing-rhythm.js';

const step = .05;

export function referenceNotes(samples, hop) {
  const pitches = samples.map(hz => hz > 0 ? Math.round(69 + 12 * Math.log2(hz / 440)) : null);
  const notes = [];
  for (let frame = 0; frame < pitches.length; frame++) {
    let note = pitches[frame];
    if (note === null) continue;
    // 平滑连续有声帧中的短抖动，保留停顿。
    if (pitches[frame - 1] != null && pitches[frame + 1] != null) {
      note = [pitches[frame - 1], note, pitches[frame + 1]].sort((a, b) => a - b)[1];
    }
    const previous = notes.at(-1);
    if (previous?.note === note && previous.end === frame) {
      previous.end = frame + 1;
    } else {
      notes.push({note, start: frame, end: frame + 1});
    }
  }
  return notes.map(({note, start, end}) => ({
    hz: 440 * 2 ** ((note - 69) / 12), start: start * hop, end: end * hop,
  }));
}

export function mountKaraokeFeedback(panel) {
  const view = document.createElement('section');
  view.className = 'sing-feedback';
  view.hidden = true;
  view.innerHTML = `<header><span class="voice-key">本人<i></i></span><span class="voice-key reference"><bdi>原唱</bdi><i></i></span><output aria-live="polite"></output><button type="button" class="live-sing" aria-pressed="false">实时跟唱</button></header>
    <div class="score-lanes"><canvas aria-label="上方为音准对照，下方为人声强弱对照"></canvas><span>音准</span><span>节奏</span></div>`;
  panel.after(view);
  return view;
}

export function drawKaraokeChart(canvas, {pos, reference, notes, rhythm, voice, pitchStyle, activePitch}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth, h = canvas.clientHeight, scale = devicePixelRatio;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w*scale) || canvas.height !== Math.round(h*scale)) {
    canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
  }
  ctx.setTransform(scale,0,0,scale,0,0); ctx.clearRect(0,0,w,h);
  const playheadX = w / 2;
  const left = pos - 3;
  const start = Math.max(0, Math.floor(left / step));
  const end = Math.ceil((left + 6) / step);
  const x = i => w * (i * step - left) / 6;
  const y = hz => Math.max(5, Math.min(h*.70, h*.38 - Math.log2(hz/240)*h*.19));
  function stroke(frames,color,track) {
    ctx.strokeStyle=color; ctx.lineWidth=2; ctx.beginPath();
    const raw=pitchStyle==='curve'||pitchStyle==='dots';
    if (track&&!raw) {
      ctx.fillStyle = color;
      for (const note of notes) {
        if (note.end <= left) continue;
        if (note.start >= left + 6) break;
        const from = Math.max(0, w * (note.start - left) / 6);
        const to = Math.min(w, w * (note.end - left) / 6);
        const inset = Math.min(.75, (to - from) / 4);
        ctx.roundRect(from + inset, y(note.hz) - 2, to - from - 2 * inset, 4, 2);
      }
      ctx.fill();
    } else {
      const hop=track?track.hop:step;
      const first=Math.max(0,Math.floor(left/hop));
      const final=Math.ceil((left+6)/hop);
      ctx.fillStyle=color;
      let connected = false;
      for (let i = first; i <= final; i++) {
        const hz = track?track.samples[i]:frames[i]?.[0];
        if (hz) {
          const xx=x(i*hop/step),yy=y(hz);
          if(pitchStyle==='dots')ctx.fillRect(xx-1,yy-1,2,2);
          else if (connected) ctx.lineTo(xx,yy);
          else ctx.moveTo(xx,yy);
        }
        connected = Boolean(hz);
      }
      ctx.stroke();
    }
  }
  function drawRhythm(levelAt, color, maxHeight, lineWidth = 1) {
    const baseline = h - .5;
    ctx.save();
    const points = [];
    for (let i = Math.floor(left / step) - 1; i <= end + 1; i++) {
      points.push({x: x(i), height: levelAt(i) * maxHeight});
    }
    const fill = ctx.createLinearGradient(0, baseline - maxHeight, 0, baseline);
    fill.addColorStop(0, color + '99');
    fill.addColorStop(1, color + '12');
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(points[0].x, baseline - points[0].height);
    // 中点二次曲线平滑连接上缘，沿节奏区底边闭合填色。
    for (let i = 0; i < points.length - 1; i++) {
      const current = points[i], next = points[i + 1];
      ctx.quadraticCurveTo(current.x, baseline - current.height,
        (current.x + next.x) / 2, baseline - (current.height + next.height) / 2);
    }
    const last = points.at(-1);
    ctx.lineTo(last.x, baseline - last.height);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
    ctx.lineTo(last.x, baseline);
    ctx.lineTo(points[0].x, baseline);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  function drawRhythmPlayhead() {
    ctx.save();
    ctx.strokeStyle = '#f9f8ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, h * .82 - .5);
    ctx.lineTo(playheadX, h - .5);
    ctx.stroke();
    ctx.restore();
  }
  ctx.lineCap='round';ctx.lineWidth=1;ctx.strokeStyle='#e0dcff38';ctx.setLineDash([3,5]);
  ctx.beginPath();
  for(let i=Math.ceil(start/10)*10;i<=end;i+=10){ctx.moveTo(x(i),0);ctx.lineTo(x(i),h*.72);}
  ctx.stroke();ctx.strokeStyle='#aaa5ff99';ctx.beginPath();ctx.moveTo(playheadX,0);ctx.lineTo(playheadX,h*.72);ctx.stroke();
  ctx.setLineDash([]);ctx.strokeStyle='#e3ddff4d';ctx.beginPath();
  for(const y of [.5,h*.72,h-.5]){ctx.moveTo(0,y);ctx.lineTo(w,y);}
  ctx.stroke();stroke([],'#aaa9c4',reference);stroke(voice,'#9391ff');
  if (rhythm.length) drawRhythm(i => rhythm[i] || 0, '#c5c1da', h * .16);
  if (voice.length) drawRhythm(i => liveRhythmLevel(voice[i]?.[1]), '#9391ff', h * .22, 1.5);
  if (rhythm.length || voice.length) drawRhythmPlayhead();
  const hz=activePitch;
  ctx.save();ctx.fillStyle=hz?'#7979ff':'#9b9ac1';ctx.shadowColor='#9993ff';ctx.shadowBlur=hz?10:4;
  ctx.beginPath();ctx.arc(playheadX,hz?y(hz):h*.72-5,4.6,0,2*Math.PI);ctx.fill();
  ctx.strokeStyle='#f9f8ff';ctx.lineWidth=1.5;ctx.stroke();ctx.restore();
}
