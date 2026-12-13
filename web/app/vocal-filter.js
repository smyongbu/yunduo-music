// 与 RecordingWorkAudio.VocalFilter 同步。65 Hz 低切，软拐点扩展器保留轻声尾音。
export class VocalFilter {
  constructor(rate) {
    this.low = [0,0];
    this.pole = Math.exp(-2*Math.PI*65/rate);
    this.release = Math.exp(-1/(.100*rate));
    this.attack = 1-Math.exp(-1/(.001*rate));
    this.peak = 0;
    this.gain = .16;
  }
  process(input,output,start=0,end=input[0].length) {
    for (let i=start;i<end;i++) {
      this.peak *= this.release;
      for (let c=0;c<output.length;c++) {
        const high = (input[c] || input[0])[i]-this.low[c];
        this.low[c] += (1-this.pole)*high;
        this.peak = Math.max(this.peak,Math.abs(high));
        output[c][i] = high;
      }
      const t = Math.max(0,Math.min(1,(this.peak-.004)/.016));
      const target = .16+.84*t*t*(3-2*t);
      this.gain += (target-this.gain)*this.attack;
      for (const channel of output) channel[i] *= this.gain;
    }
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('vocal-filter',class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.filter = new VocalFilter(sampleRate);
      this.active = true;
      this.port.onmessage = () => { this.active = false; };
    }
    process([input],[output]) {
      if (input.length) this.filter.process(input,output);
      return this.active;
    }
  });
}
