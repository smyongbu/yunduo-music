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

// UltraStar Play scoring rules adapted to this app's 50 ms reference grid.
export function scoreNotes(reference, attempts, cues = []) {
  let total = 0, hits = 0, visited = 0;
  const midi = hz => 69 + 12 * Math.log2(hz / 440);
  const lines = cues.map(() => ({expected:0, attempted:0, hits:0}));
  let line = -1;
  for (let i = 0; i < reference.length; i++) {
    while (line + 1 < cues.length && cues[line + 1] <= i) line++;
    const hz = reference[i]?.[0];
    if (!Number.isFinite(hz) || !(hz > 0)) continue;
    const attempted = attempts.has(i);
    const sung = attempts.get(i) || 0;
    const distance = Math.abs(midi(sung) - Math.round(midi(hz))) % 12;
    const hit = attempted && sung > 0 && Math.min(distance,12-distance) <= 0.5;
    total++;
    if (attempted) visited++;
    if (hit) hits++;
    if (line >= 0) {
      lines[line].expected++;
      if (attempted) lines[line].attempted++;
      if (hit) lines[line].hits++;
    }
  }
  if (!visited) return null;
  const scorable = lines.filter(item => item.expected > 0);
  const complete = scorable.filter(item => item.attempted === item.expected);
  const perfect = complete.filter(item => item.hits * 100 >= item.expected * 95).length;
  const noteBudget = scorable.length ? 9000 : 10000;
  const bonus = scorable.length ? 1000 * perfect / scorable.length : 0;
  return {score: Math.round(noteBudget * hits / total + bonus),total,hits,visited,complete:complete.length,perfect};
}
