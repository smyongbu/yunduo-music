// 歌词草稿用录音时间关联原句，剪辑和混音只改变成品的时间轴。
export function sourceLyricCues({lines,shift}, timeline) {
  return lines.filter(line => line.text && Number.isFinite(Number(line.time)))
    .map(line => ({time:timeline.recordingTime(Number(line.time)+shift),text:line.text}))
    .sort((a,b) => a.time-b.time);
}

export function mergeLyricEdits(source, edits) {
  const byTime = new Map(source.map(cue => [cue.time,cue.text]));
  for (const {time,text} of edits) byTime.set(time,text);
  return [...byTime].sort((a,b) => a[0]-b[0]).map(([time,text]) => ({time,text}));
}

export function previewLyricCues({lines,shift}, timeline, edits) {
  const source = new Map();
  const toRecording = time => timeline.recordingTime(Number(time)+shift);
  for (const line of lines) {
    if (!line.text || !Number.isFinite(Number(line.time))) continue;
    const time = toRecording(line.time);
    const words = line.words?.map(word => ({...word,time:toRecording(word.time)}));
    source.set(time,{...line,time,words});
  }
  for (const cue of edits) {
    if (source.get(cue.time)?.text !== cue.text) source.set(cue.time,cue);
  }
  return [...source.values()].sort((a,b) => a.time-b.time);
}

export function cuesInRange(cues, {start,end}) {
  return cues.filter((cue,index) =>
    cue.time < end && (cues[index+1]?.time ?? Infinity) > start);
}

// 同一句下新增的分行共用原句锚点，用户可以清空原句而不影响下句。
export function collectLyricEdits(rows, fallbackTime) {
  const byTime = new Map();
  for (const {time,text} of rows) {
    const key = Number.isFinite(time) ? time : fallbackTime;
    const lines = byTime.get(key) || [];
    lines.push(text.trim());
    byTime.set(key,lines);
  }
  return [...byTime].map(([time,lines]) => ({time,text:lines.filter(Boolean).join('\n')}));
}

export function legacyLyricEdits(text, range, source) {
  if (!text) return [];
  const original = cuesInRange(source,range);
  const rows = text.split(/\r?\n/).map((text,i) => ({
    text,time:original[Math.min(i,original.length-1)]?.time
  }));
  // 旧草稿可能删除过某句。当时只存了文本，按原选段的行序恢复关联。
  for (const cue of original.slice(rows.length)) rows.push({time:cue.time,text:''});
  return collectLyricEdits(rows,range.start);
}

export function completedLyricCues(cues, range, mapTime = time => time, textLimit = 20000) {
  const mapped = cues.map(cue => ({...cue,time:mapTime(cue.time)}));
  const selected = [];
  let remaining = textLimit;
  for (const cue of cuesInRange(mapped,range)) {
    if (remaining <= 0) break;
    const text = cue.text.slice(0,remaining);
    if (text) remaining -= text.length+1;
    selected.push({time:Math.max(0,cue.time-range.start),text});
  }
  return selected.some(cue => cue.text) ? selected : [];
}
