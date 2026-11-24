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
