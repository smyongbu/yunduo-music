import { PitchDetector } from './vendor/pitchy.js';

export const step = 0.05;
export function measure(samples, detector, rate) {
  let power = 0;
  for (const value of samples) power += value * value;
  const rms = Math.sqrt(power / samples.length);
  if (rms < 0.005) return [0, rms];
  const [hz, clarity] = detector.findPitch(samples, rate);
  return [clarity >= 0.88 && hz >= 65 && hz <= 1100 ? hz : 0, rms];
}
export { PitchDetector };

// 仅整理原唱参考线。两侧音高接近且中间仍有声音时，修补短暂漏检或孤立的倍频／分频尖峰。
export function refinePitchContour(frames, candidates) {
  const contour = candidates.slice();
  const distance = (a, b) => Math.abs(12 * Math.log2(a / b));
  const maxMissing = Math.round(0.15 / step);
  for (let left = 0; left < contour.length - 2; left++) {
    const anchor = contour[left];
    if (!anchor) continue;
    for (let right = left + 1; right < contour.length && right <= left + maxMissing + 1; right++) {
      const hz = contour[right];
      if (hz && distance(anchor, hz) <= 2) {
        for (let i = left + 1; i < right; i++)
          contour[i] = anchor * Math.pow(hz / anchor, (i - left) / (right - left));
        left = right - 1;
        break;
      }
      if (frames[right][1] < 0.005) break;
      if (hz) {
        const ratio = Math.max(hz / anchor, anchor / hz);
        const harmonic = Math.round(ratio);
        if (harmonic < 2 || harmonic > 5 || distance(ratio, harmonic) > 1.5) break;
      }
    }
  }
  return contour;
}

// Compare voiced frames after estimating entry delay. Keep timing error in its own score.
export function scoreLine(reference, voice, start, end) {
  const indices = [];
  for (let i = start; i < end; i++) if (reference[i]?.[0]) indices.push(i);
  if (indices.length < 4) return null;
  let best = 0, bestFit = -Infinity;
  for (let shift = -10; shift <= 10; shift++) {
    let fit = 0;
    for (const i of indices) {
      const hz = voice[i + shift]?.[0];
      if (hz) fit += 1 + 0.25 * Math.exp(-Math.abs(12 * Math.log2(hz / reference[i][0])));
    }
    fit -= Math.abs(shift) * 0.001;
    if (fit > bestFit) { bestFit = fit; best = shift; }
  }
  let pitch = 0, overlap = 0, union = 0;
  for (let i = start; i < end; i++) {
    const ref = reference[i]?.[0], actual = voice[i + best]?.[0];
    if (ref && actual) pitch += Math.max(0, 1 - Math.abs(12 * Math.log2(actual / ref)) / 2);
    if (ref && voice[i]?.[0]) overlap++;
    if (ref || voice[i]?.[0]) union++;
  }
  return {pitch: Math.round(100 * pitch / indices.length),
    rhythm: Math.round(100 * overlap / Math.max(1, union) * Math.max(0, 1 - Math.abs(best) / 12))};
}
