// Independent 40 ms IMA ADPCM blocks. A lost packet never changes the next predictor.
const VoiceCodec = (() => {
  const steps = [
    7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,
    60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,
    337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,
    1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,
    5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,
    16818,18500,20350,22385,24623,27086,29794,32767
  ];
  const change = [-1,-1,-1,-1,2,4,6,8];
  function advance(s, code) {
    const step = steps[s.index];
    const delta = (step >> 3) + (code & 4 ? step : 0) +
      (code & 2 ? step >> 1 : 0) + (code & 1 ? step >> 2 : 0);
    s.value = Math.max(-32768, Math.min(32767, s.value + (code & 8 ? -delta : delta)));
    s.index = Math.max(0, Math.min(88, s.index + change[code & 7]));
    return s.value;
  }
  function encode(data) {
    const pcm = new Int16Array(data);
    if (pcm.length !== 640) throw new Error('Invalid PCM block');
    const block = new Uint8Array(324);
    new DataView(block.buffer).setInt16(0, pcm[0], true);
    const s = { value: pcm[0], index: 0 };
    while (s.index < 88 && steps[s.index] < Math.abs(pcm[1] - pcm[0])) s.index++;
    block[2] = s.index;
    for (let i = 1; i < pcm.length; i++) {
      const step = steps[s.index];
      let diff = pcm[i] - s.value, code = diff < 0 ? 8 : 0;
      diff = Math.abs(diff);
      if (diff >= step) { code |= 4; diff -= step; }
      if (diff >= (step >> 1)) { code |= 2; diff -= step >> 1; }
      if (diff >= (step >> 2)) code |= 1;
      advance(s, code);
      block[4 + ((i - 1) >> 1)] |= code << (i % 2 ? 0 : 4);
    }
    return block;
  }
  function decode(data) {
    if (data.byteLength === 1280) return new Int16Array(data);
    const block = new Uint8Array(data);
    if (block.length !== 324 || block[2] > 88) throw new Error('Invalid ADPCM block');
    const s = { value: new DataView(data).getInt16(0, true), index: block[2] };
    const pcm = new Int16Array(640);
    pcm[0] = s.value;
    for (let i = 1; i < pcm.length; i++) {
      const pair = block[4 + ((i - 1) >> 1)];
      pcm[i] = advance(s, i % 2 ? pair & 15 : pair >> 4);
    }
    return pcm;
  }
  return { encode, decode };
})();
if (typeof module !== 'undefined') module.exports = VoiceCodec;
