import { measure, PitchDetector, step } from './sing-analysis.js';

self.onmessage = ({data: {samples, rate}}) => {
  const size = 1024, hop = Math.round(rate * step);
  const detector = PitchDetector.forFloat32Array(size);
  const frames = [];
  for (let center = 0; center < samples.length; center += hop) {
    const start = Math.max(0, center - size / 2);
    frames.push(start + size <= samples.length ? measure(samples.subarray(start, start + size), detector, rate) : [0, 0]);
  }
  self.postMessage(frames);
};
