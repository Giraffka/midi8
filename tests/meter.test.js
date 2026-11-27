const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PPQ,MAX_BARS,MAX_TICKS,normalizeTimeSignature,isValidTimeSignature,ticksPerBeat,ticksPerBar,
  maxProjectTicks}=require('../mobile/meter');
const {arrangementLength,maxDurationSeconds,generateArrangement,makeNote,adaptPhraseToMeter,
  encodeMidi,inspectMidi,materializeMidi,decodeMidi}=require('../mobile/engine');

const meter=(numerator,denominator)=>({numerator,denominator});
const waltz=meter(3,4),fifths=meter(1,5);
const events=notes=>notes.map(({part,pitch,start,duration,velocity})=>[start,part,pitch,duration,velocity])
  .sort((a,b)=>a[0]-b[0] || a[1].localeCompare(b[1]) || a[2]-b[2]);

test('written signatures are preserved and every supported beat has exact MIDI boundaries',()=>{
  assert.deepEqual(normalizeTimeSignature(),meter(4,4));
  assert.deepEqual(normalizeTimeSignature(meter(6,8)),meter(6,8));
  for (let n=1;n<=32;n++) for (let d=1;d<=32;d++) {
    const value=meter(n,d);
    assert.equal(isValidTimeSignature(value),4*PPQ%d===0);
    if (isValidTimeSignature(value)) {
      assert.equal(ticksPerBeat(value),1920/d);
      assert.equal(ticksPerBar(value),n*1920/d);
    }
  }
  for (const value of [meter(0,4),meter(33,4),meter(1,7),meter(3.5,4),meter(3,'4')]) {
    assert.throws(()=>normalizeTimeSignature(value),/размер/);
  }
});

test('native riffs use notated beats with a stronger downbeat and retain the old 4/4 performance',()=>{
  const options={genre:'house',bars:4,bpm:120,seed:'meter',instruments:['drums']};
  const standard=generateArrangement(options);
  assert.deepEqual(events(standard.notes),events(generateArrangement({...options,timeSignature:meter(4,4)}).notes));
  for (const signature of [waltz,fifths]) {
    const take=generateArrangement({...options,timeSignature:signature}),beat=ticksPerBeat(signature);
    const kicks=take.notes.filter(n=>n.pitch===36);
    assert.deepEqual(kicks.map(n=>n.start),Array.from({length:4*signature.numerator},(_,i)=>i*beat));
    assert.equal(take.lengthTicks,signature===waltz?5760:1536);
    assert.equal(take.lengthTicks*60/(120*PPQ),signature===waltz?6:1.6);
    if (signature===waltz) {
      for (let i=0;i<kicks.length;i+=3) assert(kicks[i].velocity>Math.max(kicks[i+1].velocity,kicks[i+2].velocity));
    }
    for (const id of ['drums','keys','violin','bass']) {
      const solo=generateArrangement({...options,bars:1,timeSignature:signature,instruments:[id]});
      assert(solo.notes.length && solo.notes.every(n=>n.start>=0 && n.duration>0 && n.start+n.duration<=solo.lengthTicks));
    }
  }
});

test('custom meter honors elapsed seconds, arbitrary append offsets and both timeline bounds',()=>{
  for (const timeSignature of [waltz,fifths,meter(32,1)]) {
    const bpm=120,bar=ticksPerBar(timeSignature),offset=bar+17,limit=maxProjectTicks(timeSignature);
    const out=generateArrangement({genre:'ballad',timeSignature,bpm,offset,durationSeconds:1,seed:7});
    assert.equal(out.lengthTicks,960);
    assert(out.notes.length && out.notes.every(n=>n.start>=offset && n.start+n.duration<=offset+960));
    const ceiling=Math.floor(limit/bar);
    assert.equal(arrangementLength(ceiling,bpm,null,null,timeSignature),ceiling*bar);
    assert.throws(()=>arrangementLength(ceiling+1,bpm,null,null,timeSignature),/Максимальная длина/);
    assert.equal(maxDurationSeconds(bpm,limit-960,timeSignature),1);
    assert.throws(()=>generateArrangement({bars:1,offset:limit-bar+1,timeSignature}),/пределы/);
  }
  assert.equal(maxProjectTicks(fifths),MAX_BARS*384);
  assert.equal(maxProjectTicks(meter(32,1)),MAX_TICKS);
});

test('binary MIDI time signatures and the nonbinary text marker round-trip with exact ticks and section markers',()=>{
  for (const signature of [waltz,meter(6,8),fifths,meter(2,5)]) {
    const bar=ticksPerBar(signature),length=3*bar+7;
    const notes=[makeNote('violin',76,bar-12,bar+30,84),makeNote('drums',36,bar*2,17,98)];
    const sections=[{type:'chorus',label:'Припев',start:bar,lengthTicks:bar}];
    const file=Buffer.from(encodeMidi(notes,120,length,sections,signature));
    if (signature.denominator===5) {
      assert(file.includes(Buffer.from('MIDI/8 meter '+signature.numerator+'/5')));
      assert(!file.includes(Buffer.from([255,88,4])));
    } else {
      assert(file.includes(Buffer.from([255,88,4,signature.numerator,Math.log2(signature.denominator),
        signature.numerator===6?36:24,8])));
    }
    const inspected=inspectMidi(file);
    assert.deepEqual(inspected.timeSignature,signature);
    const mapping=Object.fromEntries(inspected.sources.map(source=>[source.id,source.suggestedPart]));
    for (const take of [materializeMidi(inspected,mapping),decodeMidi(file)]) {
      assert.deepEqual(take.timeSignature,signature);
      assert.deepEqual(take.sections,sections);
      assert.equal(take.lengthTicks,length);
      assert.deepEqual(events(take.notes),events(notes));
    }
  }
  const original={bpm:90,lengthTicks:3840,notes:[makeNote('keys',60,960,1920,100)]};
  const adapted=adaptPhraseToMeter(original,fifths);
  assert.equal(adapted.lengthTicks,768);
  assert.deepEqual(adapted.notes[0],{...original.notes[0],start:192,duration:384});
});
