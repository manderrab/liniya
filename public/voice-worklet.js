// Mono PCM. Average input samples into 40 ms frames at 16 kHz.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(640);
    this.phase = this.i = this.sum = this.count = 0;
  }
  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    for (const sample of input) {
      this.sum += sample;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frame[this.i++] = Math.round(32767 * Math.max(-1, Math.min(1, this.sum / this.count)));
      this.sum = this.count = 0;
      if (this.i === this.frame.length) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new Int16Array(640);
        this.i = 0;
      }
    }
    return true;
  }
}
registerProcessor('voice-capture', VoiceCapture);
