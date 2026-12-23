// Inspect real output samples after resampling, before the speaker gain.
module.exports = function monitor() {
  window.audibleFrames = window.played = window.softFrames = window.worklets = 0;
  window.AudioWorkletNode = class extends AudioWorkletNode {
    constructor(ctx, name, options) {
      super(ctx,name,options);
      if (name === 'voice-capture') {
        window.captureNode = this;
        window.worklets++;
        return;
      }
      const meter = ctx.createAnalyser();
      meter.fftSize = 2048;
      this.connect(meter);
      const data = new Float32Array(meter.fftSize);
      const id = setInterval(() => {
        meter.getFloatTimeDomainData(data);
        const peak = Math.max(...data);
        if (peak > 0.001) { window.played++; window.audibleFrames++; }
        if (peak > 55/32768 && peak < 65/32768 && Math.min(...data) < -55/32768) window.softFrames++;
      },40);
      this.disconnect = () => { clearInterval(id); super.disconnect(); };
    }
  };
};
