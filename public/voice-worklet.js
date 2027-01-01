// Mono PCM. Average input samples into 40 ms frames at 16 kHz.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(640);
    this.phase = this.i = this.sum = this.count = 0;
    this.stopped = false;
    this.port.onmessage = () => { this.stopped = true; };
  }
  process(inputs) {
    if (this.stopped) return false;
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

// One continuous, fixed-pitch renderer per participant. The queue contains
// every sample, including silence. Prime on network starvation, never on level.
class VoicePlayback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Int16Array(16000);
    this.live = true;
    this.reset();
    this.port.onmessage = ({data}) => {
      if (data === 'stop') { this.live = false; return; }
      if (data === 'reset') { this.reset(); return; }
      if (!(data instanceof Int16Array) || data.length !== 640) return;
      for (let i = 0; i < data.length; i++) this.ring[this.write++ % this.ring.length] = data[i];
      // A stalled tab can deliver a whole second at once. Prefer current audio
      // over playing that backlog or discarding the newest syllables.
      // Allow a delayed batch to refill the adaptive buffer without
      // dropping its first syllables. Bound latency after a long freeze.
      if (this.write - this.read > 7680) {
        this.read = this.write - 1920;
        this.trimBurst = true;
        this.prime = 1920;
        this.phase = 0;
        this.fade = 0;
      }
    };
  }
  reset() {
    this.read = this.write = this.phase = this.fade = this.last = 0;
    this.playing = this.trimBurst = false;
    this.starved = 0;
    this.prime = 1920;
  }
  process(inputs, outputs) {
    if (!this.live) return false;
    const out = outputs[0][0], ring = this.ring;
    if (this.trimBurst) {
      this.read = this.write - 1920;
      this.trimBurst = false;
    }
    if (!this.playing && this.write - this.read >= this.prime) {
      this.playing = true;
      this.starved = 0;
    }
    for (let i = 0; i < out.length; i++) {
      if (!this.playing || this.read >= this.write) {
        if (this.playing) {
          this.playing = false;
          this.fade = 0;
          this.starved = 1;
          this.prime = Math.min(5120, this.prime + 640);
        }
        // Measure the arrival gap only while waiting for the first
        // packet. A 240 ms stall needs eight frames including headroom.
        if (this.starved && this.read >= this.write) {
          this.starved++;
          const gapFrames = Math.floor(this.starved * 25 / sampleRate);
          this.prime = Math.min(5120, Math.max(this.prime, (gapFrames + 4) * 640));
        }
        this.last *= 0.95;
        out[i] = Math.abs(this.last) < 1e-7 ? 0 : this.last;
        continue;
      }
      const a = ring[this.read % ring.length];
      const b = this.read + 1 < this.write ? ring[(this.read + 1) % ring.length] : a;
      this.fade = Math.min(1, this.fade + 500 / sampleRate);
      this.last = (a + (b - a) * this.phase / sampleRate) * this.fade / 32768;
      out[i] = this.last;
      this.phase += 16000;
      if (this.phase >= sampleRate) {
        const n = Math.floor(this.phase / sampleRate);
        this.phase -= n * sampleRate;
        this.read += n;
      }
    }
    return true;
  }
}
registerProcessor('voice-playback', VoicePlayback);
