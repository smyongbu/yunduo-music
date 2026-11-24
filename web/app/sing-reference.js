import { measure, PitchDetector, refinePitchContour, step } from './sing-analysis.js';

self.onmessage = ({data: {samples, rate}}) => {
  const size = 1024, hop = Math.round(rate * step);
  const detector = PitchDetector.forFloat32Array(size);
  const shortSize = size / 2;
  const shortDetector = PitchDetector.forFloat32Array(shortSize);
  const frames = [];
  const candidates = [];
  for (let center = 0; center < samples.length; center += hop) {
    const start = Math.max(0, center - size / 2);
    const frame = start + size <= samples.length ? measure(samples.subarray(start, start + size), detector, rate) : [0, 0];
    frames.push(frame);
    let hz = frame[0];
    if (!hz && frame[1] >= 0.005) {
      const middle = start + size / 4;
      hz = measure(samples.subarray(middle, middle + shortSize), shortDetector, rate)[0];
    }
    candidates.push(hz);
  }
  self.postMessage({frames, contour: refinePitchContour(frames, candidates)});
};
