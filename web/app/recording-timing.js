// 录音时间以干声文件为准。原唱和伴奏共用原曲时间。
export function recordingTiming({offset = 0, rate = 1, delay = 0} = {}) {
  const start = Number(offset) || 0;
  const latency = Number(delay) || 0;
  const speed = Number(rate) > 0 && Number.isFinite(Number(rate)) ? Number(rate) : 1;
  return {
    rate: speed,
    songTime: seconds => start + (seconds - latency) * speed,
    recordingTime: seconds => (seconds - start) / speed + latency,
  };
}
