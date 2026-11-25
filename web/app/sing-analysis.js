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

// One vote per visited time slot. Silence is a miss, unvisited slots are excluded.
export function scoreNotes(reference, attempts, cues = []) {
  let total = 0, hits = 0;
  const midi = hz => Math.round(69 + 12 * Math.log2(hz / 440));
  const lines = new Map();
  let line = -1;
  let lastLine = null;
  for (let i = 0; i < reference.length; i++) {
    while (line + 1 < cues.length && cues[line + 1] <= i) line++;
    const hz = reference[i]?.[0];
    if (!(hz > 0)) continue;
    const attempted = attempts.has(i);
    const sung = attempts.get(i) || 0;
    const hit = attempted && sung > 0 && midi(sung) === midi(hz);
    if (attempted) {
      total++;
      if (hit) hits++;
    }
    if (!lastLine || lastLine.index !== line) {
      lastLine = {index:line, expected:0, attempted:0, hits:0};
      lines.set(line,lastLine);
    }
    lastLine.expected++;
    if (attempted) lastLine.attempted++;
    if (hit) lastLine.hits++;
  }
  if (!total) return null;
  const complete = [...lines.values()].filter(item => item.index >= 0 && item.attempted === item.expected);
  const perfect = complete.filter(item => item.hits === item.expected).length;
  const noteBudget = complete.length ? 9000 : 10000;
  const score = Math.round(noteBudget * hits / total + (complete.length ? 1000 * perfect / complete.length : 0));
  return {score, total, hits, complete:complete.length, perfect};
}
