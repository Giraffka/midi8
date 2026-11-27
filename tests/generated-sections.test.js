const test=require('node:test');
const assert=require('node:assert/strict');
const {BAR_TICKS:BAR,PPQ,MAX_NOTES,generateArrangement,encodeMidi,decodeMidi}=require('../mobile/engine');
const {SECTION_TYPES}=require('../mobile/sectionMarkers');
const {arrangeGeneratedSections}=require('../mobile/generatedSections');

const all=SECTION_TYPES.map(s=>s.id);
const inSection=(notes,section)=>notes.filter(n=>n.start>=section.start && n.start<section.start+section.lengthTicks);
const voice=notes=>new Set(notes.map(n=>n.part));
function note(id,part,pitch,start,duration,velocity=87) {
  return {id,part,pitch,start,duration,velocity};
}
function validate(arrangement) {
  const {notes,lengthTicks,sections}=arrangement;
  assert.equal(new Set(notes.map(n=>n.id)).size,notes.length);
  assert.ok(notes.length<=MAX_NOTES);
  assert.ok(notes.every(n=>Number.isInteger(n.start) && n.start>=0 && Number.isInteger(n.duration) &&
    n.duration>=1 && n.start+n.duration<=lengthTicks && n.velocity>=1 && n.velocity<=127));
  let at=0;
  for (const s of sections) {
    assert.equal(s.start,at);assert.ok(s.lengthTicks>0);at+=s.lengthTicks;
  }
  assert.equal(at,lengthTicks);
}

test('five-minute drum and bass keeps its broken kick and snare groove and exports all section markers exactly',()=>{
  const raw=generateArrangement({genre:'dnb',bpm:187,durationMinutes:5,key:6,mode:'minor',seed:53});
  const out=arrangeGeneratedSections(raw,[...all].reverse());
  validate(out);
  assert.deepEqual(out.sections.map(s=>s.type),all);
  assert.equal(out.lengthTicks,5*187*PPQ);
  assert.deepEqual(voice(out.notes),voice(raw.notes));
  const written=new Map(raw.notes.map(n=>[n.id,n]));
  for (const part of ['bass','violin']) {
    let release=0;
    for (const n of out.notes.filter(n=>n.part===part).sort((a,b)=>a.start-b.start)) {
      assert.ok(n.start>=release,part+' should stay monophonic');
      if (written.has(n.id)) assert.equal(n.pitch,written.get(n.id).pitch);
      release=n.start+n.duration;
    }
  }
  assert.equal(out.sections[0].start,0);
  assert.ok(out.sections.slice(1).every(s=>s.start%(4*BAR)===0));
  for (const s of out.sections.filter(s=>s.type!=='breakdown')) {
    const beat=notes=>inSection(notes,s).filter(n=>n.part==='drums' && [35,36,37,38,39,40].includes(n.pitch))
      .map(n=>[n.start,n.pitch].join('/')).sort();
    assert.deepEqual(beat(out.notes),beat(raw.notes),s.type);
  }
  const encoded=decodeMidi(encodeMidi(out.notes,out.bpm,out.lengthTicks,out.sections));
  assert.equal(encoded.lengthTicks,out.lengthTicks);assert.equal(encoded.bpm,187);
  assert.deepEqual(encoded.sections,out.sections);assert.deepEqual(voice(encoded.notes),voice(raw.notes));
});

test('an outro never prolongs an earlier chord against a later bass change',()=>{
  const raw={bpm:100,lengthTicks:BAR,notes:[
    note('c','keys',60,0,PPQ),note('e','keys',64,0,PPQ),note('f#','bass',42,2*PPQ,PPQ)]};
  const out=arrangeGeneratedSections(raw,['outro']);
  assert.ok(out.notes.filter(n=>n.part==='keys').every(n=>n.start+n.duration===PPQ));
  const last=out.notes.find(n=>n.part==='bass');
  assert.equal(last.start+last.duration,BAR);
});

test('each GPT section repeats its own authored material; pitches, rests, note-offs and chord voicings survive',()=>{
  const authored=[];
  for (const [i,pitch] of [60,62,64,65,67,69,71,72].entries()) {
    const at=i*BAR;
    authored.push(note('k'+i,'keys',pitch,at,PPQ),note('h'+i,'keys',pitch+4,at,PPQ/2));
    authored.push(note('s'+i,'drums',38,at+PPQ+117,64),note('v'+i,'violin',92,at+3*PPQ,PPQ/2));
  }
  const phrase={notes:authored,lengthTicks:8*BAR,bpm:89};
  const raw=JSON.stringify(phrase);
  const out=arrangeGeneratedSections({...phrase,lengthTicks:80*BAR+37},all,phrase);
  validate(out);
  const pitchSets=[[60],[62,64],[65,67],[69],[71],[72]];
  for (const [i,s] of out.sections.entries()) {
    const lane=inSection(out.notes,s);
    const keys=lane.filter(n=>n.part==='keys');
    assert.deepEqual(new Set(keys.map(n=>n.pitch)),new Set(pitchSets[i].flatMap(p=>[p,p+4])),s.type);
    assert.ok(lane.filter(n=>n.part==='violin').every(n=>n.pitch===92),'Authored violin register');
    if (s.type==='bridge') {
      const opening=keys.filter(n=>n.start===keys[0].start);
      assert.equal(opening.length,2);assert.ok(opening[0].start>s.start);
      assert.ok(opening[0].start+opening[0].duration<=s.start+PPQ);
      assert.ok(opening[1].start+opening[1].duration<=s.start+PPQ/2);
    }
    if (s.type!=='outro') {
      assert.ok(keys.every(n=>n.duration<=PPQ),'No new notes sustained through a rest or next chord');
    }
  }
  assert.equal(JSON.stringify(phrase),raw);
  const silence={...phrase,notes:authored.filter(n=>n.start<BAR)};
  const sparse=arrangeGeneratedSections({...silence,lengthTicks:32*BAR},['verse','chorus'],silence);
  assert.equal(inSection(sparse.notes,sparse.sections[1]).length,0,'An authored multi-bar rest stays silent');
});

test('all six roles fit a one-second solo, including pickups and an exact fractional ending',()=>{
  const phrase={lengthTicks:BAR,bpm:63,notes:[note(44,'violin',81,7,350),note(45,'violin',79,3*PPQ,PPQ)]};
  const lengthTicks=504;
  const out=arrangeGeneratedSections({...phrase,lengthTicks},all,phrase);
  validate(out);assert.equal(out.sections.length,6);assert.deepEqual(voice(out.notes),new Set(['violin']));
  assert.ok(out.sections.some(s=>inSection(out.notes,s).length===0),'sub-beat rests remain real rests');
  assert.ok(out.notes.some(n=>n.pitch===79),'a late source entry survives the short fit');
  assert.ok(out.notes.some(n=>n.start+n.duration===lengthTicks));
  const decoded=decodeMidi(encodeMidi(out.notes,out.bpm,lengthTicks,out.sections));
  assert.deepEqual(decoded.sections,out.sections);
  assert.equal(arrangeGeneratedSections(phrase,[]),phrase);
  assert.throws(()=>arrangeGeneratedSections(phrase,['unknown']),/тип части/);
});

test('repeating a dense source stays within the MIDI note limit while protecting each track',()=>{
  const phrase={bpm:160,lengthTicks:BAR,notes:[]};
  for (let i=0;i<16;i++) {
    const at=i*120;
    for (const [part,root,count] of [['drums',35,12],['keys',48,11],['bass',36,1],['violin',76,1]]) {
      for (let p=0;p<count;p++) phrase.notes.push(note(phrase.notes.length,part,root+p,at,115));
    }
  }
  const out=arrangeGeneratedSections({...phrase,lengthTicks:400*BAR},['verse','chorus'],phrase);
  validate(out);
  assert.ok(out.notes.length>=MAX_NOTES*.85);
  for (const s of out.sections) assert.deepEqual(voice(inSection(out.notes,s)),voice(phrase.notes));
});
