// 原唱人声的音量起伏提示，不是逐字边界或鼓点检测，不参与评分。
// 参考峰值筛选的局部对比/最小间隔原则；不复制第三方代码。
export function vocalAccents(rms, step = .05) {
  if (!(step > 0) || !Number.isFinite(step) || !rms?.length) return [];
  const levels = Array.from(rms, value => Number.isFinite(value) ? Math.max(0, value) : 0);
  const quantile = (values, fraction) => {
    values.sort((a, b) => a - b);
    return values[Math.floor((values.length - 1) * fraction)] || 0;
  };
  const typical = quantile(levels.filter(value => value > 0), .9);
  if (typical < .0004) return [];
  // 轻微平滑抑制单帧抖动；按整首音频计算，拖动播放位置不会改变结果。
  const smooth = levels.map((value, i) => ((levels[i - 1] ?? value) + 2 * value + (levels[i + 1] ?? value)) / 4);
  const radius = Math.max(2, Math.round(1 / step));
  const valleyRadius = Math.max(2, Math.round(.3 / step));
  const separation = Math.max(1, Math.ceil(.2 / step));
  const accents = [];
  for (let i = 0; i < smooth.length; i++) {
    const peak = smooth[i];
    if (peak <= (smooth[i - 1] || 0) || peak < (smooth[i + 1] || 0)) continue;
    const nearby = smooth.slice(Math.max(0, i - radius), i + radius + 1);
    const ceiling = quantile(nearby, .9);
    const floor = quantile(nearby, .2);
    const gate = Math.max(.0004, typical * .025, floor + (ceiling - floor) * .2);
    if (peak <= gate) continue;
    const from = Math.max(0, i - valleyRadius);
    let valley = i === 0 ? 0 : smooth[from], valleyIndex = from;
    for (let j = from; j < i; j++) {
      if (smooth[j] <= valley) { valley = smooth[j]; valleyIndex = j; }
    }
    const rise = peak - valley;
    // 持续长音的轻微颤动和缓慢衰减不反复标记，保留真正再起的重音。
    if (rise < Math.max(ceiling * .22, typical * .025, .0004)) continue;
    let onset = valleyIndex;
    while (onset < i && smooth[onset] < valley + rise * .3) onset++;
    const strength = Math.min(1, rise / Math.max(ceiling, .0004));
    const candidate = {time: onset * step, strength};
    const previous = accents.at(-1);
    if (previous && candidate.time - previous.time < separation * step) {
      if (strength > previous.strength) accents[accents.length - 1] = candidate;
    } else accents.push(candidate);
  }
  return accents;
}
