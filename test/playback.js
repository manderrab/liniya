const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const codec = require('../public/voice-codec');
for (const sampleRate of [44100,48000]) {
  const processors = {};
  vm.runInNewContext(fs.readFileSync('public/voice-worklet.js','utf8'), {
    sampleRate, Int16Array, AudioWorkletProcessor:class { constructor(){this.port={};} },
    registerProcessor(name,ctor){processors[name]=ctor;}
  });
  const player = new processors['voice-playback']();
  const capture = new processors['voice-capture']();
  const push = data=>player.port.onmessage({data});
  const pending = [];
  // Bursts and late arrivals up to 65 ms. Keep WebSocket order.
  const delays = [0,0,0,65,4,0,20,50,0,0,10];
  let at = 0, index = 0;
  capture.port.postMessage = data=>{
    pending.push({at:at + delays[index++ % delays.length]*sampleRate/1000,
      pcm:codec.decode(codec.encode(data).buffer)});
  };
  const wave = new Float32Array(sampleRate*3);
  // Alternate loud and very soft onsets, with 5, 40, 250 and 500 ms pauses.
  const spans = [[0,300,0.12],[305,605,0.002],[645,945,0.08],[1195,1495,0.002],[1995,2295,0.12]];
  for(const [from,to,amplitude] of spans) {
    for(let i=Math.round(from*sampleRate/1000);i<to*sampleRate/1000;i++)
      wave[i] = amplitude * Math.sin(2*Math.PI*200*i/sampleRate);
  }
  const out = new Float32Array(wave.length);
  for(;at+128<=wave.length;at+=128){
    capture.process([[wave.subarray(at,at+128)]]);
    while(pending.length && pending[0].at<=at) push(pending.shift().pcm);
    player.process([],[[out.subarray(at,at+128)]]);
  }
  const offset = out.findIndex(v=>Math.abs(v)>0.00001);
  assert(offset>0 && offset/sampleRate<0.125);
  for(const [from,to,amp] of spans) {
    const start = offset + Math.round(from*sampleRate/1000);
    const window = out.subarray(start, start+Math.round((to-from)*sampleRate/1000));
    assert(Math.max(...window.subarray(0,Math.ceil(sampleRate*0.005)))>amp*0.45);
    const crossings=window.reduce((n,v,i)=>n+Number(i>0 && v>0 && window[i-1]<=0),0);
    assert(Math.abs(crossings-60)<=1, 'Pitch changed: '+crossings);
    for(let i=0;i<window.length-0.01*sampleRate;i+=Math.round(sampleRate*0.01))
      assert(Math.max(...window.subarray(i,i+0.01*sampleRate))>amp*0.6);
  }
  push('reset');
  for(let i=1;i<=25;i++) push(new Int16Array(640).fill(i*100));
  const chunk = new Float32Array(128);
  player.process([],[[chunk]]);
  assert(chunk[127]>2000/32768);
  push('reset');
  chunk.fill(0);
  player.process([],[[chunk]]);
  assert(chunk.every(v=>v===0));
  console.log(sampleRate, 'Hz: pauses, pitch, jitter and queue OK. First output', (1000*offset/sampleRate).toFixed(1),'ms');
}
