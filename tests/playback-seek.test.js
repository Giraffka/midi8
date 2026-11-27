const test = require('node:test');
const assert = require('node:assert/strict');
const {BLOCK, RATE, prepareWave, renderWave} = require('../mobile/synth.js');

function samples(wave) {
  const bytes = Buffer.concat([...wave.pcmBlocks()]);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
}

function note(part, pitch, start, duration) {
  return {part, pitch, start, duration, velocity: 100};
}

test('seeking preserves the phase, envelope and drum decay heard at the same point in uninterrupted audio', () => {
  const scenarios = [
    {notes: [note('keys', 62, 0, 850), note('keys', 65, 20, 675)], seek: 390},
    {notes: [note('bass', 39, 0, 525)], seek: 535},
    {notes: [note('drums', 49, 30, 1)], seek: 140},
    {notes: [note('drums', 46, 400, 1), note('drums', 42, 450, 1)], seek: 465}
  ];
  for (const {notes, seek} of scenarios) {
    const full = samples(prepareWave(notes, 113, 1200));
    const wave = prepareWave(notes, 113, 1200, seek);
    const tail = samples(wave);
    assert.equal(tail.length, full.length - wave.firstFrame);
    assert.equal(tail[0], 0);
    assert.ok(tail.some(value => Math.abs(value) > 10));
    // The first 96 samples have a click-prevention fade. Allow rounding at wavetable boundaries.
    let squaredError = 0;
    for (let i = 96; i < tail.length; i++) squaredError += (tail[i] - full[wave.firstFrame + i]) ** 2;
    assert.ok(Math.sqrt(squaredError / (tail.length - 96)) < 1);
  }
});

test('a seek into the fifth minute writes just the remaining audio, including leading silence', () => {
  const bpm = 120;
  const end = 5 * bpm * 480;
  const seek = end - 960;
  const notes = [note('keys', 72, 0, 480), note('drums', 36, end - 480, 1)];
  const [header, ...blocks] = renderWave(notes, bpm, end, seek);
  assert.equal(blocks.length, Math.ceil(RATE / BLOCK));
  assert.equal(header.byteLength, 44);
  assert.equal(new DataView(header.buffer).getUint32(40, true), RATE * 2);
  const remaining = samples(prepareWave(notes, bpm, end, seek));
  assert.equal(remaining.length, RATE);
  assert.ok(remaining.subarray(0, RATE / 2).every(sample => sample === 0));
  assert.ok(remaining.subarray(RATE / 2).some(sample => sample !== 0));
});

test('seek positions are clamped to the timeline and the end has no remaining PCM', () => {
  const notes = [note('keys', 62, 0, 240)];
  assert.equal(prepareWave(notes, 120, 480, -9).startTick, 0);
  assert.equal(prepareWave(notes, 120, 480, 100.8).startTick, 101);
  for (const seek of [480, 700]) {
    const wave = prepareWave(notes, 120, 480, seek);
    assert.equal(wave.startTick, 480);
    assert.equal(wave.frames, 0);
    assert.deepEqual([...wave.pcmBlocks()], []);
  }
});
