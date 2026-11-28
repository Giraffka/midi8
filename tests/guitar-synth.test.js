const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareWave, RATE} = require('../mobile/synth.js');

function note(part, pitch=57, start=0, duration=960, velocity=96) {
  return {part,pitch,start,duration,velocity};
}

function render(notes, seek=0) {
  const wave = prepareWave(notes,120,1920,seek);
  const bytes = Buffer.concat([...wave.pcmBlocks()]);
  return {pcm:new Int16Array(bytes.buffer,bytes.byteOffset,bytes.length/2), first:wave.firstFrame};
}

function rms(pcm, start, seconds=0.025) {
  const window = pcm.subarray(Math.round(start*RATE),Math.round((start+seconds)*RATE));
  return Math.sqrt(window.reduce((sum,sample)=>sum+sample**2,0)/window.length)/32768;
}

function harmonic(pcm, hz) {
  const start = Math.round(0.075*RATE), count = Math.round(0.025*RATE);
  let re = 0, im = 0;
  for (let i=0;i<count;i++) {
    const sample = pcm[start+i]*(0.5-0.5*Math.cos(2*Math.PI*i/count));
    const phase = 2*Math.PI*i*hz/RATE;
    re+=sample*Math.cos(phase);
    im+=sample*Math.sin(phase);
  }
  return Math.hypot(re,im);
}

test('the clean rhythm pick decays sooner than the overdriven lead and both differ from the keys', () => {
  const rhythm = render([note('guitar1')]).pcm;
  const lead = render([note('guitar2')]).pcm;
  const keys = render([note('keys')]).pcm;
  const early = rms(rhythm,0.01);
  assert.ok(early>0.05 && early<0.2);
  assert.ok(rms(rhythm,0.85)<early*0.45);
  assert.ok(rms(lead,0.85)>rms(lead,0.02)*0.6);
  assert.ok(rms(lead,1.08)>0.005);
  assert.equal(rms(rhythm,1.08),0);
  assert.equal(rms(lead,1.2),0);
  const second = pcm=>harmonic(pcm,440)/harmonic(pcm,220);
  assert.ok(second(rhythm)>second(lead)*1.4);
  assert.ok(second(lead)>second(keys)*1.5);
});

test('the chord and lead retain headroom, MIDI velocity, and their exact waveform after seeks', () => {
  const chord = [40,47,52].map(pitch=>note('guitar1',pitch,90,570,112));
  const notes = [...chord,note('guitar2',71,0,980,108)];
  const full = render(notes).pcm;
  const peak = full.reduce((largest,value)=>Math.max(largest,Math.abs(value)),0)/32768;
  assert.ok(peak>0.25 && peak<0.85);
  for (const part of ['guitar1','guitar2']) {
    const forte = render([note(part,64,0,960,115)]).pcm;
    const piano = render([note(part,64,0,960,48)]).pcm;
    assert.ok(rms(forte,0.08)>2*rms(piano,0.08));
  }
  // Include the pick attack, sustained vibrato, rhythm release and lead release.
  for (const tick of [3,94,380,675,775,1000]) {
    const {pcm,first} = render(notes,tick);
    assert.deepEqual(pcm.subarray(96),full.subarray(first+96));
  }
});
