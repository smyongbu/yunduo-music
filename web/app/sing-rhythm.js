// 仅处理节奏区的显示包络，不改动音准数据、歌词时间或评分。
export function vocalEnvelope(rms, step = .05, pitch = null) {
  if (!(step > 0) || !Number.isFinite(step) || !rms?.length) return [];
  const levels = Array.from(rms, value => Number.isFinite(value) ? Math.max(0, value) : 0);
  const quantile = (values, fraction) => {
    values.sort((a, b) => a - b);
    return values[Math.floor((values.length - 1) * fraction)] || 0;
  };
  const typical = quantile(levels.filter(value => value > 0), .9);
  if (typical < .0004) return levels.map(() => 0);
  const smooth = values => values.map((value, i) =>
    ((values[i - 1] ?? value) + 2 * value + (values[i + 1] ?? value)) / 4);
  const energy = smooth(levels);
  const radius = Math.max(1, Math.round(1.5 / step));
  const hasPitch = pitch?.samples?.length && Number.isFinite(pitch.hop) && pitch.hop > 0;
  const envelope = energy.map((level, i) => {
    // 音高附近保留 100ms 清辅音/气声边缘，远离演唱的分离残留不抬成波团。
    if (hasPitch) {
      const first = Math.max(0, Math.floor((i * step - .1) / pitch.hop));
      const last = Math.min(pitch.samples.length - 1, Math.ceil((i * step + .1) / pitch.hop));
      let voiced = false;
      for (let j = first; j <= last; j++) {
        if (Number.isFinite(pitch.samples[j]) && pitch.samples[j] > 0) { voiced = true; break; }
      }
      if (!voiced) return 0;
    }
    const nearby = energy.slice(Math.max(0, i - radius), i + radius + 1);
    const scale = Math.max(typical * .2, quantile(nearby, .95));
    const floor = quantile(nearby, .25);
    const gate = Math.max(.0004, scale * .4, Math.min(floor, scale * .55));
    // 软门限 + 向下扩展：弱声快速收细，强声仍保留连续包络，不强制抽取重音。
    const relative = Math.max(0, Math.min(1, (level - gate) / Math.max(.0004, scale - gate)));
    return relative ** 1.8;
  });
  // 对整首曲目一次计算，轻微平滑边缘；窗口滚动不会改变波形或自动放大停顿。
  return smooth(envelope).map(value => value < .015 ? 0 : value);
}

// 本人波形使用固定的分贝刻度，让弱声可见，同时保留停顿和强弱差。
export function liveRhythmLevel(rms) {
  if (!Number.isFinite(rms) || rms <= .001) return 0;
  const decibels = 20 * Math.log10(rms);
  return Math.min(1, (decibels + 60) / 40) ** 1.15;
}
