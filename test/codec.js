const assert = require('node:assert/strict');
const codec = require('../public/voice-codec');
for (const amplitude of [0, 20, 100, 1000, 30000]) {
  for (const hz of [100, 400, 1000]) {
    const pcm = Int16Array.from({length:640}, (_,i) =>
      Math.round(amplitude * Math.sin(2*Math.PI*i*hz/16000)));
    const block = codec.encode(pcm.buffer);
    assert.equal(block.length, 324);
    const restored = codec.decode(block.buffer);
    const error = pcm.reduce((v,x,i) => v + (x-restored[i])**2, 0);
    const power = pcm.reduce((v,x) => v + x*x, 0);
    assert(error <= power / 100, 'Excessive distortion at ' + hz + ' Hz, amplitude ' + amplitude);
    assert.deepEqual(codec.decode(pcm.buffer), pcm);
  }
}
