// Simulate ordered WebSocket delivery delayed by repeated cellular stalls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
for (const sampleRate of [44100,48000]) {
  let Player;
  vm.runInNewContext(fs.readFileSync('public/voice-worklet.js','utf8'), {
    sampleRate, Int16Array, AudioWorkletProcessor:class { constructor(){this.port={};} },
    registerProcessor(name,ctor){if(name==='voice-playback') Player=ctor;}
  });
  const p=new Player(), out=new Float32Array(128);
  let next=0, missing=0, pauses=0, inGap=false;
  const frames=250;
  const arrivals=Array.from({length:frames},(_,i)=>{
    const ms=i*40;
    return ms%1200 < 240 && ms>=1200 ? ms-ms%1200+240 : ms;
  });
  for(let at=0;at<sampleRate*10;at+=128){
    const cursor=p.read;
    while(next<frames && arrivals[next]<=1000*at/sampleRate)
      p.port.onmessage({data:new Int16Array(640).fill(1000+next++)});
    const before=p.read;
    assert.equal(p.read,cursor,"Late batch discarded audio");
    p.process([],[[out]]);
    assert(p.read-before<=Math.ceil(128*16000/sampleRate),"Unexpected playback jump");
    if(p.read===before && at>sampleRate/2){
      missing+=128;
      if(!inGap) pauses++;
      inGap=true;
    }else inGap=false;
  }
  console.log(sampleRate,{pauses,missingMs:Math.round(missing*1000/sampleRate),delayMs:(p.write-p.read)/16});
  assert(pauses<=1 && missing/sampleRate<0.21);
  assert(p.write-p.read<=6400 && p.write-p.read>=3840);
}
