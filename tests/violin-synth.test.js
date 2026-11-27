const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareWave, RATE} = require('../mobile/synth.js');

function render(part, seek = 0) {
  const note = {part, pitch: 69, start: 0, duration: 960, velocity: 100};
  const wave = prepareWave([note], 120, 1440, seek);
  const bytes = Buffer.concat([...wave.pcmBlocks()]);
  return {wave, pcm: new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)};
}

function rms(pcm, start, duration) {
  const window = pcm.subarray(Math.round(start * RATE), Math.round((start + duration) * RATE));
  return Math.sqrt(window.reduce((sum, value) => sum + value * value, 0) / window.length);
}

function partial(pcm, frequency, time) {
  let re = 0, im = 0;
  const count = Math.round(0.025 * RATE);
  const start = Math.round(time * RATE) - Math.floor(count / 2);
  for (let i = 0; i < count; i++) {
    const sample = pcm[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / count));
    const phase = 2 * Math.PI * frequency * (start + i) / RATE;
    re += sample * Math.cos(phase);
    im -= sample * Math.sin(phase);
  }
  return {strength: Math.hypot(re, im), phase: Math.atan2(im, re)};
}

test('the bow enters gently, sustains and releases with stronger upper harmonics than keys and bass', () => {
  const violin = render('violin').pcm;
  assert.ok(rms(violin, 0, 0.02) < 0.4 * rms(violin, 0.08, 0.02));
  assert.ok(rms(violin, 0.9, 0.05) > 0.8 * rms(violin, 0.1, 0.05));
  assert.ok(rms(violin, 1.005, 0.02) > 2 * rms(violin, 1.09, 0.02));
  assert.equal(rms(violin, 1.2, 0.02), 0);
  function brightness(pcm) {
    const upper = [5, 6, 7, 8].reduce((sum, h) => sum + partial(pcm, 440 * h, 0.12).strength, 0);
    return upper / partial(pcm, 440, 0.12).strength;
  }
  for (const part of ['keys', 'bass']) assert.ok(brightness(violin) > 3 * brightness(render(part).pcm));
});

test('sustained notes develop gentle vibrato after the attack and keep it in phase during a seek', () => {
  const {pcm} = render('violin');
  function frequencySwing(start, steps) {
    const measured = [];
    for (let i = 0; i < steps; i++) {
      const time = start + 0.015 * i;
      const delta = partial(pcm, 440, time + 0.01).phase - partial(pcm, 440, time).phase;
      measured.push(Math.atan2(Math.sin(delta), Math.cos(delta)) / (2 * Math.PI * 0.01));
    }
    return Math.max(...measured) - Math.min(...measured);
  }
  assert.ok(frequencySwing(0.08, 5) < 1);
  const sustained = frequencySwing(0.51, 20);
  assert.ok(sustained > 4 && sustained < 12);
  for (const tick of [20, 170, 270, 580, 980]) {
    const tail = render('violin', tick);
    // The transport applies a four-millisecond ramp at the new starting point.
    assert.deepEqual(tail.pcm.subarray(96), pcm.subarray(tail.wave.firstFrame + 96));
  }
});
