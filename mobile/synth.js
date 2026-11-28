// Mono PCM keeps the preview portable across the native iOS and Android audio players.
export const RATE = 22050;
const PPQ = 480;
export const BLOCK = 16384;
const TABLE_SIZE = 2048;
const TAU = Math.PI * 2;
const drumCache = new Map();

function makeTable(harmonics) {
  return Float32Array.from({length:TABLE_SIZE}, (_, i) => {
    const phase = i * TAU / TABLE_SIZE;
    return harmonics.reduce((sum, strength, index) => sum + strength * Math.sin((index + 1) * phase), 0);
  });
}

const keysWave = makeTable([0.75, 0.17, 0.09, 0.065, 0.03]);
const bassWave = makeTable([0.85, 0.24, 0.13, 0.055]);
const sine = makeTable([1]);
const tableMask = TABLE_SIZE-1;
const violinWaves = new Map();

// A bowed string is rich in harmonics. The body and bridge emphasize frequency bands
// shared by all pitches. Cache one band-limited period per MIDI note.
function violinWave(pitch, frequency) {
  if (violinWaves.has(pitch)) return violinWaves.get(pitch);
  const wave = new Float32Array(TABLE_SIZE);
  const harmonics = Math.min(24,Math.floor(RATE*0.48/frequency));
  for (let h=1;h<=harmonics;h++) {
    const hz = h*frequency;
    const body = 0.64 + 0.75/(1+((hz-520)/210)**2) + 1.7/(1+((hz-2650)/720)**2);
    const bowPosition = 0.63+0.37*Math.abs(Math.sin(h*0.41));
    const gain = body*bowPosition/h;
    for (let i=0;i<TABLE_SIZE;i++) wave[i]+=gain*sine[(i*h)&tableMask];
  }
  let peak = 0.001;
  for (const sample of wave) peak=Math.max(peak,Math.abs(sample));
  for (let i=0;i<TABLE_SIZE;i++) wave[i]/=peak;
  violinWaves.set(pitch,wave);
  return wave;
}

function makeContactNoise() {
  // Repeatable pick and bow contact noise, band-shaped by two one-pole filters.
  let seed = 8321, fast = 0, slow = 0;
  return Float32Array.from({length:TABLE_SIZE},()=>{
    seed = (Math.imul(seed,1664525)+1013904223)>>>0;
    const noise = seed/2147483648-1;
    fast+=0.72*(noise-fast);
    slow+=0.16*(noise-slow);
    return fast-slow;
  });
}
const contactNoise = makeContactNoise();

const guitarWaves = {guitar1:new Map(), guitar2:new Map()};

function guitarWave(part, pitch, frequency) {
  const cache = guitarWaves[part];
  if (cache.has(pitch)) return cache.get(pitch);
  const lead = part === 'guitar2';
  const body = new Float32Array(TABLE_SIZE);
  const pick = new Float32Array(TABLE_SIZE);
  const count = Math.min(48,Math.floor(RATE*0.48/frequency));
  for (let harmonic=1;harmonic<=count;harmonic++) {
    const hz = harmonic*frequency;
    // Plucking and pickup positions shape the clean string. The overdriven amp
    // adds odd harmonics, with a midrange lift and a guitar cabinet's treble roll-off.
    const pickup = Math.sin(harmonic*(lead ? 0.53 : 0.28));
    const pluck = Math.sin(harmonic*(lead ? 0.37 : 0.51));
    const string = pluck*pickup/(harmonic**1.85);
    const drive = lead ? (harmonic%2 ? 0.19 : 0.045)/harmonic : 0;
    const mids = lead ? 1+0.65/(1+((hz-1450)/720)**2) : 1;
    const cabinet = mids/(1+(hz/(lead ? 3100 : 4600))**4);
    const warm = (string+drive)*cabinet;
    const bright = warm*(1+(lead ? 0.55 : 1.65)*hz/(hz+1200));
    for (let i=0;i<TABLE_SIZE;i++) {
      const partial = sine[(i*harmonic)&tableMask];
      body[i]+=warm*partial;
      pick[i]+=bright*partial;
    }
  }
  let peak = 0.001;
  for (let i=0;i<TABLE_SIZE;i++) peak=Math.max(peak,Math.abs(body[i]));
  for (let i=0;i<TABLE_SIZE;i++) {
    pick[i]=(pick[i]-body[i])/peak;
    body[i]/=peak;
  }
  const wave = {body,pick};
  cache.set(pitch,wave);
  return wave;
}

function guitarVoice(note, start, hold, level) {
  const lead = note.part==='guitar2';
  const frequency = 440*2**((note.pitch-69)/12);
  const velocity = note.velocity/127;
  // Short rhythm notes have a palm-muted decay. Sustained chords can ring out.
  const ring = Math.min(1,hold/(0.35*RATE));
  const release = Math.round(RATE*(lead ? 0.07+0.09*ring : 0.023+0.04*ring));
  const vibratoHz = 5.15+0.2*Math.sin(note.pitch);
  return {
    start,end:start+hold+release,hold,release,level:level*(lead ? 0.32 : 0.29),
    guitar:guitarWave(note.part,note.pitch,frequency),increment:frequency*TABLE_SIZE/RATE,
    attack:RATE*(lead ? 0.008 : 0.0025),pickStrength:0.4+0.6*velocity,
    pickDecay:lead ? 19 : 36,bodyDecay:lead ? 2.1 : 11-6*ring,
    sustain:lead ? 0.69 : 0.16+0.18*ring,noiseOffset:note.pitch*53,
    vibratoIncrement:vibratoHz*TABLE_SIZE/RATE,
    vibratoDepth:lead ? TABLE_SIZE*frequency*(2**(15/1200)-1)/(TAU*vibratoHz) : 0
  };
}

function drumSample(pitch) {
  if (drumCache.has(pitch)) return drumCache.get(pitch);
  const kick = pitch === 35 || pitch === 36;
  const rim = pitch === 37 || pitch === 75 || pitch === 76;
  const clap = pitch === 39;
  const snare = pitch === 38 || pitch === 40;
  const tom = [41,43,45,47,48,50].includes(pitch);
  const hat = [42,44,46].includes(pitch);
  const cymbal = [49,51,52,53,55,57,59].includes(pitch);
  const duration = kick ? 0.34 : rim ? 0.085 : tom ? 0.34 : snare || clap ? 0.25 :
    cymbal ? 0.95 : pitch === 46 ? 0.35 : hat ? 0.09 : 0.18;
  const samples = new Float32Array(Math.ceil(duration * RATE));
  let seed = 95164 + pitch, previousNoise = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i / RATE;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    const highNoise = (noise - previousNoise) / 2;
    previousNoise = noise;
    let value;
    if (kick) {
      const phase = TAU * (48*time + 2.8*(1-Math.exp(-time*54)));
      value = 0.91*Math.sin(phase)*Math.exp(-time*16) + 0.09*noise*Math.exp(-time*240);
    } else if (rim || tom) {
      const frequency = rim ? 690 : 83*2**((pitch-41)/14);
      const phase = TAU * (frequency*time + 0.32*(1-Math.exp(-time*28)));
      value = (Math.sin(phase) + 0.32*Math.sin(phase*1.63))*Math.exp(-time*(rim ? 75 : 16))*0.57;
    } else if (snare || clap) {
      const bursts = clap && time < 0.039 ? 0.45+0.55*Math.cos(TAU*time/0.013) : 1;
      value = (0.72*highNoise*bursts + (snare ? 0.36*Math.sin(TAU*184*time)*Math.exp(-time*33) : 0)) * Math.exp(-time*22);
    } else {
      const metal = Math.sin(TAU*3120*time) * Math.sin(TAU*4660*time);
      value = (0.8*highNoise + 0.18*metal) * Math.exp(-5*time/duration) * (hat ? 0.56 : 0.67);
    }
    samples[i] = value * Math.min(1, i/12, (samples.length-i-1)/64);
  }
  drumCache.set(pitch, samples);
  return samples;
}

function voiceFor(note, framesPerTick) {
  const start = Math.round(note.start * framesPerTick);
  const level = (note.velocity / 127) ** 1.35;
  if (note.part === 'drums') {
    const sample = drumSample(note.pitch);
    return {start, end:start+sample.length, level, sample, pitch:note.pitch};
  }
  const hold = Math.max(1, Math.round(note.duration * framesPerTick));
  if (note.part==='guitar1' || note.part==='guitar2') return guitarVoice(note,start,hold,level);
  if (note.part==='violin') {
    const frequency = 440*2**((note.pitch-69)/12);
    const vibratoHz = 5.35 + 0.18*Math.sin(note.pitch);
    const release = Math.round(RATE*(0.07+0.08*Math.min(1,hold/(0.28*RATE))));
    return {
      start,end:start+hold+release,hold,release,level:level*0.31,
      violin:violinWave(note.pitch,frequency),increment:frequency*TABLE_SIZE/RATE,
      attack:RATE*(0.074-0.035*note.velocity/127),noiseOffset:note.pitch*43,
      vibratoIncrement:vibratoHz*TABLE_SIZE/RATE,
      vibratoPhaseDepth:TABLE_SIZE*frequency*(2**(16/1200)-1)/(TAU*vibratoHz)
    };
  }
  const bass = note.part === 'bass';
  const release = Math.round(RATE * (bass ? 0.055 : 0.12));
  return {
    start, end:start+hold+release, hold, release,
    level:level*(bass ? 0.49 : 0.28),
    table:bass ? bassWave : keysWave,
    increment:(440*2**((note.pitch-69)/12))*TABLE_SIZE/RATE,
    decay:bass ? 0.8 : 1.8, sustain:bass ? 0.58 : 0.11
  };
}

function mixVoice(buffer, firstFrame, voice) {
  const from = Math.max(0, voice.start-firstFrame);
  const until = Math.min(buffer.length, voice.end-firstFrame);
  let age = firstFrame + from - voice.start;
  if (voice.sample) {
    for (let i = from; i < until; i++, age++) {
      buffer[i] += voice.level * voice.sample[age];
    }
    return;
  }
  if (voice.guitar) {
    const bodyStep = Math.exp(-voice.bodyDecay/RATE), pickStep = Math.exp(-voice.pickDecay/RATE);
    let body = Math.exp(-voice.bodyDecay*age/RATE);
    let pick = voice.pickStrength*Math.exp(-voice.pickDecay*age/RATE);
    for (let i=from;i<until;i++,age++) {
      let phase = age*voice.increment;
      if (voice.vibratoDepth && age>0.15*RATE) {
        const depth = Math.min(1,(age-0.15*RATE)/(0.24*RATE))*voice.vibratoDepth;
        phase+=depth*sine[Math.floor(age*voice.vibratoIncrement)&tableMask];
      }
      const index = Math.floor(phase)&tableMask;
      const contact = Math.max(0,1-age/(0.012*RATE));
      const noise = contact*0.085*contactNoise[(age+voice.noiseOffset)&tableMask];
      const tone = voice.guitar.body[index]+pick*(voice.guitar.pick[index]+noise);
      const attack = Math.min(1,Math.min(age,voice.hold)/voice.attack);
      const release = Math.min(1,(voice.hold+voice.release-age)/voice.release);
      buffer[i]+=voice.level*attack*release*release*(voice.sustain+(1-voice.sustain)*body)*tone;
      pick*=pickStep;
      body*=bodyStep;
    }
    return;
  }
  if (voice.violin) {
    for (let i=from;i<until;i++,age++) {
      const contact = Math.min(1,Math.min(age,voice.hold)/voice.attack);
      const attack = contact*contact*(3-2*contact);
      const release = Math.min(1,(voice.hold+voice.release-age)/voice.release);
      const blend = Math.min(1,Math.max(0,(age-0.18*RATE)/(0.25*RATE)));
      const vibrato = blend*sine[Math.floor(age*voice.vibratoIncrement)&tableMask];
      // Absolute age keeps pitch, bow contact and vibrato phase continuous across seeks.
      const phase = age*voice.increment+vibrato*voice.vibratoPhaseDepth;
      const tone = voice.violin[Math.floor(phase)&tableMask];
      const friction = Math.max(0,1-age/(0.072*RATE))*contactNoise[(age+voice.noiseOffset)&tableMask];
      buffer[i]+=voice.level*attack*release*release*(tone*(1+0.025*vibrato)+0.16*friction);
    }
    return;
  }
  let phase = (age * voice.increment) % TABLE_SIZE;
  let decay = Math.exp(-voice.decay*age/RATE);
  const decayStep = Math.exp(-voice.decay/RATE);
  for (let i = from; i < until; i++, age++) {
    const attack = Math.min(1, age/64);
    const release = age < voice.hold ? 1 : 1-(age-voice.hold)/voice.release;
    const amp = voice.level * (voice.sustain+(1-voice.sustain)*decay) * attack * release * release;
    buffer[i] += voice.table[Math.floor(phase)]*amp;
    phase += voice.increment;
    if (phase >= TABLE_SIZE) phase -= TABLE_SIZE;
    decay *= decayStep;
  }
}

export function waveHeader(frames) {
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  function tag(offset, value) {
    for (let i = 0; i < 4; i++) bytes[offset + i] = value.charCodeAt(i);
  }
  tag(0,'RIFF');
  view.setUint32(4,36+frames*2,true);
  tag(8,'WAVE');
  tag(12,'fmt ');
  view.setUint32(16,16,true);
  view.setUint16(20,1,true);
  view.setUint16(22,1,true);
  view.setUint32(24,RATE,true);
  view.setUint32(28,RATE*2,true);
  view.setUint16(32,2,true);
  view.setUint16(34,16,true);
  tag(36,'data');
  view.setUint32(40,frames*2,true);
  return bytes;
}

// Prepare the voices once, then render contiguous PCM blocks across all playlist items.
export function prepareWave(notes, bpm, lengthTicks, startTick = 0) {
  if (!Number.isFinite(bpm) || bpm <= 0) throw Error('Укажите корректный темп.');
  if (lengthTicks != null && (!Number.isSafeInteger(lengthTicks) || lengthTicks <= 0)) {
    throw Error('Укажите корректную длительность.');
  }
  if (!notes.length && lengthTicks == null) throw Error('Добавьте ноты для воспроизведения.');
  if (!Number.isFinite(startTick)) throw Error('Укажите корректную позицию воспроизведения.');
  const endTick = lengthTicks ?? notes.reduce((end,note)=>Math.max(end,note.start+note.duration),0);
  startTick = Math.min(endTick,Math.max(0,Math.round(startTick)));
  const framesPerTick = RATE*60/(PPQ*bpm);
  const firstFrame = Math.round(startTick*framesPerTick);
  // All releases, drum samples and hat chokes fit inside a one-second lookback.
  // Sustained pitched notes also need their original attack for the oscillator phase.
  const voices = notes.filter(note=>{
    if (lengthTicks!=null && note.start>=lengthTicks) return false;
    const latestTick = note.part==='drums' ? note.start : note.start+note.duration;
    return latestTick*framesPerTick+RATE>firstFrame;
  })
    .map(note=>voiceFor(note,framesPerTick)).sort((a,b)=>a.start-b.start);
  let nextClosedHat = Infinity;
  for (let i = voices.length-1; i >= 0; i--) {
    const voice = voices[i];
    if (voice.pitch === 42 || voice.pitch === 44) nextClosedHat = voice.start;
    if (voice.pitch === 46) voice.end = Math.min(voice.end, nextClosedHat);
  }
  const musicalFrames = Math.max(1,Math.round(endTick*framesPerTick));
  const endFrame = lengthTicks == null
    ? voices.reduce((end,voice)=>Math.max(end,voice.end),musicalFrames)
    : musicalFrames;
  const frames = startTick===endTick ? 0 : endFrame-firstFrame;
  function* pcmBlocks() {
    let next = 0, active = [];
    for (let first=firstFrame; first<firstFrame+frames; first+=BLOCK) {
      const mix = new Float32Array(Math.min(BLOCK,endFrame-first));
      active = active.filter(voice=>voice.end > first);
      while (next<voices.length && voices[next].start<first+mix.length) {
        const voice = voices[next++];
        if (voice.end>first) active.push(voice);
      }
      for (const voice of active) mixVoice(mix,first,voice);
      const pcm = new Int16Array(mix.length);
      for (let i = 0; i < mix.length; i++) {
        const amplitude = mix[i];
        const compressed = amplitude / (1+0.65*Math.abs(amplitude));
        pcm[i] = Math.round(Math.min(1,Math.max(-1,compressed))*32767);
      }
      // A few milliseconds of ramp avoid clicks when entering or leaving a sounding note.
      const fadeFrames = Math.min(96,frames);
      if (startTick>0 && first===firstFrame) {
        for (let i=0;i<fadeFrames;i++) pcm[i]*=i/fadeFrames;
      }
      if (lengthTicks!=null && first+pcm.length>endFrame-fadeFrames) {
        for (let i=Math.max(0,endFrame-fadeFrames-first);i<pcm.length;i++) {
          pcm[i]*=(endFrame-first-i-1)/fadeFrames;
        }
      }
      yield new Uint8Array(pcm.buffer);
    }
  }
  return {frames,firstFrame,framesPerTick,startTick,endTick,pcmBlocks};
}

export function* renderWave(notes, bpm, lengthTicks, startTick = 0) {
  const wave = prepareWave(notes,bpm,lengthTicks,startTick);
  yield waveHeader(wave.frames);
  yield* wave.pcmBlocks();
}
