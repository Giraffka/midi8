const test=require('node:test');
const assert=require('node:assert/strict');
const {BAR_TICKS:BAR,PPQ,MAX_BARS,MAX_NOTES,encodeMidi,decodeMidi}=require('../mobile/engine');
const {SECTION_TYPES,appendSongSection}=require('../mobile/songSections');
const {mergeLayerSections}=require('../mobile/sectionMarkers');
const {ticksPerBar}=require('../mobile/meter');

const note=(id,part,pitch,start,duration,velocity)=>({id,part,pitch,start,duration,velocity});
const project={
  title:'Мой мотив',genre:'custom',key:2,mode:'minor',bpm:83,lengthTicks:2*BAR-67,bars:2,
  notes:[
    note('d', 'drums',36,0,60,101),note('h','drums',42,253,45,65),
    note('s','drums',38,PPQ,53,89),note('k1','keys',62,0,460,76),
    note('k2','keys',65,0,460,72),note('b','bass',38,0,600,88),
    note('v','violin',77,240,610,71),note('v2','violin',81,PPQ+240,475,68),
    note('b2','bass',45,BAR,700,84),note('k3','keys',69,BAR+253,600,70)
  ]
};
function additions(result) {return result.notes.filter(n=>n.start>=project.lengthTicks);}
const pitchedClasses=notes=>new Set(notes.map(n=>n.part+'/'+(n.part==='drums'?n.pitch:n.pitch%12)));
const shape=(notes,offset)=>notes.map(({part,pitch,start,duration,velocity})=>[part,pitch,start-offset,duration,velocity]);

test('sections develop the source motif while preserving its tracks, key, tempo and fractional ending',()=>{
  const snapshot=JSON.stringify(project);
  const patterns=new Map(),allowed=pitchedClasses(project.notes);
  for (const type of SECTION_TYPES) {
    const result=appendSongSection(project,type.id,4),extra=additions(result);
    assert.equal(result.bpm,83);
    assert.equal(result.key,2);
    assert.equal(result.mode,'minor');
    assert.equal(result.title,project.title);
    assert.equal(result.lengthTicks,project.lengthTicks+4*BAR);
    assert.equal(result.bars,6);
    assert.deepEqual(result.sections,[{type:type.id,label:type.label,start:project.lengthTicks,lengthTicks:4*BAR}]);
    assert(result.notes.slice(0,project.notes.length).every((n,i)=>n===project.notes[i]));
    assert.deepEqual(new Set(extra.map(n=>n.part)),new Set(project.notes.map(n=>n.part)));
    for (const pitch of pitchedClasses(extra)) assert(allowed.has(pitch));
    assert.equal(new Set(result.notes.map(n=>n.id)).size,result.notes.length);
    assert(extra.every(n=>Number.isInteger(n.duration) && n.duration>0 && n.start+n.duration<=result.lengthTicks &&
      n.velocity>=1 && n.velocity<=127 && n.pitch>=0 && n.pitch<=127));
    patterns.set(type.id,extra);
  }
  assert.equal(JSON.stringify(project),snapshot);
  assert.equal(new Set([...patterns.values()].map(notes=>JSON.stringify(shape(notes,project.lengthTicks)))).size,6);
  assert(patterns.get('verse').some(n=>n.start-project.lengthTicks===253)); // source swing
  assert(patterns.get('chorus').some(n=>n.part==='keys' && n.pitch===77)); // opens the voicing
  assert(patterns.get('chorus').length>patterns.get('intro').length);
  assert(patterns.get('breakdown').filter(n=>n.part!=='drums').every(n=>n.duration<=PPQ/4));
  assert(patterns.get('bridge').some(n=>n.duration>PPQ));
  const cadence=patterns.get('outro').filter(n=>n.start>=project.lengthTicks+3*BAR);
  assert(cadence.every(n=>n.start===project.lengthTicks+3*BAR));
  assert(cadence.filter(n=>n.part!=='drums').every(n=>n.duration===BAR-PPQ/2));
});

test('prepending an intro shifts original notes and markers without mutating either undo snapshot',()=>{
  const verse=appendSongSection(project,'verse',2),snap=JSON.stringify(verse);
  const intro=appendSongSection(verse,'intro',4,'start');
  assert.deepEqual(intro.sections,[
    {type:'intro',label:'Вступление',start:0,lengthTicks:4*BAR},
    {...verse.sections[0],start:verse.sections[0].start+4*BAR}
  ]);
  const shifted=intro.notes.filter(n=>n.start>=4*BAR);
  assert.deepEqual(shifted,verse.notes.map(n=>({...n,start:n.start+4*BAR})));
  assert.equal(JSON.stringify(verse),snap);
  const decoded=decodeMidi(encodeMidi(intro.notes,intro.bpm,intro.lengthTicks,intro.sections));
  assert.deepEqual(decoded.sections,intro.sections);
  assert.equal(decoded.lengthTicks,intro.lengthTicks);
  const other=appendSongSection(project,'chorus',2);
  const expanded=appendSongSection(intro,'chorus',2);
  assert.deepEqual(shape(additions(other),project.lengthTicks),shape(expanded.notes.filter(n=>n.start>=intro.lengthTicks),intro.lengthTicks));
});

test('silent beginnings, imported pickups, drum-only and melodic-only projects retain their sounds',()=>{
  for (const part of ['drums','keys','bass','violin']) {
    const raw={genre:'imported',key:0,mode:'major',bpm:101,bars:14,
      notes:[note('single',part,part==='drums'?94:127,12*BAR+377,203,126)]};
    for (const {id,defaultBars} of SECTION_TYPES) {
      const out=appendSongSection(raw,id);
      const added=out.notes.slice(1);
      assert(added.length>0);
      assert(added.every(n=>n.part===part && n.pitch===raw.notes[0].pitch));
      assert.equal(out.sections[0].start,14*BAR);
      assert.equal(out.sections[0].lengthTicks,defaultBars*BAR);
    }
  }
  const withVerse=appendSongSection(project,'verse',1);
  const oldSource={...withVerse,notes:withVerse.notes.filter(n=>n.part!=='violin' || n.start>=project.lengthTicks)};
  const out=appendSongSection(oldSource,'chorus',1);
  assert(out.notes.some(n=>n.start>=oldSource.lengthTicks && n.part==='violin'));
});

test('invalid choices and hard limits leave the project untouched and exact boundaries are accepted',()=>{
  assert.throws(()=>appendSongSection({...project,notes:[]},'verse'),/добавьте в проект ноты/);
  assert.throws(()=>appendSongSection(project,'unknown'),/тип части/);
  for (const bars of [0,-1,1.5,NaN,Infinity,null,'3',MAX_BARS+1]) {
    assert.throws(()=>appendSongSection(project,'verse',bars),/длину части/);
  }
  assert.throws(()=>appendSongSection(project,'verse',4,'middle'),/место для части/);
  const fits={...project,lengthTicks:(MAX_BARS-1)*BAR};
  assert.equal(appendSongSection(fits,'verse',1).lengthTicks,MAX_BARS*BAR);
  assert.throws(()=>appendSongSection({...fits,lengthTicks:fits.lengthTicks+1},'verse',1),/максимальную длину/);
  const crowded={...project,lengthTicks:BAR,notes:Array.from({length:MAX_NOTES-1},(_,id)=>note(id,'keys',60,0,100,80))};
  assert.throws(()=>appendSongSection(crowded,'chorus',1),/места для нот/);
  assert.equal(crowded.notes.length,MAX_NOTES-1);
  assert.equal(crowded.sections,undefined);
});

test('custom section lengths fit the remaining timeline including a fractional final bar',()=>{
  const source={...project, lengthTicks:BAR, notes:[note('root','bass',38,0,PPQ,88)]};
  const snapshot=JSON.stringify(source);
  const max=appendSongSection(source,'verse',MAX_BARS-1);
  assert.equal(max.lengthTicks,MAX_BARS*BAR);
  assert.equal(max.sections[0].lengthTicks,(MAX_BARS-1)*BAR);
  assert.equal(max.notes.length,MAX_BARS);
  assert.throws(()=>appendSongSection(source,'verse',MAX_BARS),/максимальную длину/);
  for (const {id} of SECTION_TYPES) {
    const partial={...source,lengthTicks:(MAX_BARS-18)*BAR+1};
    const fits=appendSongSection(partial,id,17);
    assert.equal(fits.sections[0].start,partial.lengthTicks);
    assert.equal(fits.lengthTicks,partial.lengthTicks+17*BAR);
    assert.throws(()=>appendSongSection(partial,id,18),/максимальную длину/);
  }
  assert.equal(JSON.stringify(source),snapshot);
});

test('a long custom verse reaches the exact note limit and fails atomically one bar later',()=>{
  const notes=Array.from({length:60},(_,id)=>note(id,'keys',62,id*24,12,80));
  const source={...project,lengthTicks:BAR,bars:1,notes};
  const original=JSON.stringify(source);
  const max=MAX_NOTES/notes.length-1;
  assert.equal(appendSongSection(source,'verse',max).notes.length,MAX_NOTES);
  assert.throws(()=>appendSongSection(source,'verse',max+1),/места для нот/);
  assert.equal(JSON.stringify(source),original);
});

test('inserting before an interior bar preserves surrounding music and splits the containing section',()=>{
  const start=2*BAR,inserted=3*BAR;
  const held=note('held','violin',77,start-300,810,74);
  const hit=note('hit','drums',49,start-60,300,104);
  const onBoundary=note('on','bass',41,start,250,80);
  const source={...project,lengthTicks:5*BAR-27,bars:5,notes:[...project.notes,held,hit,onBoundary],
    sections:[
      {type:'intro',label:'Вступление',start:0,lengthTicks:BAR},
      {type:'chorus',label:'Припев',start:BAR+100,lengthTicks:2*BAR},
      {type:'outro',label:'Концовка',start:4*BAR,lengthTicks:BAR-27}
    ]};
  const untouched=JSON.stringify(source);
  const out=appendSongSection(source,'verse',3,{beforeBar:3});
  assert.equal(JSON.stringify(source),untouched);
  assert.equal(out.lengthTicks,source.lengthTicks+inserted);
  assert.deepEqual(out.sections,[
    source.sections[0],
    {...source.sections[1],lengthTicks:BAR-100},
    {type:'verse',label:'Куплет',start,lengthTicks:inserted},
    {...source.sections[1],start:start+inserted,lengthTicks:BAR+100},
    {...source.sections[2],start:4*BAR+inserted}
  ]);
  assert.deepEqual(out.notes.find(n=>n.id===held.id),{...held,duration:300});
  assert.deepEqual(out.notes.find(n=>n.id===hit.id),{...hit,duration:60});
  assert.deepEqual(out.notes.find(n=>n.id===onBoundary.id),{...onBoundary,start:start+inserted});
  const after=out.notes.filter(n=>n.start>=start+inserted);
  assert.equal(after.length,2);
  const resumed=after.find(n=>n.part==='violin');
  assert.ok(resumed);
  assert.deepEqual(resumed,{...held,id:resumed.id,start:start+inserted,duration:510});
  assert.equal(new Set(out.notes.map(n=>n.id)).size,out.notes.length);
  for (const n of project.notes) assert.strictEqual(out.notes.find(other=>other.id===n.id),n);
  const midi=decodeMidi(encodeMidi(out.notes,out.bpm,out.lengthTicks,out.sections));
  assert.equal(midi.lengthTicks,out.lengthTicks);
  assert.deepEqual(midi.sections,out.sections);
  assert.equal(midi.notes.length,out.notes.length);
});

test('one-based placement accepts the last partial bar, exact section edges, and validates the bar number',()=>{
  for (const {id} of SECTION_TYPES) {
    const atLast=appendSongSection(project,id,1,{beforeBar:2});
    assert.equal(atLast.sections[0].start,BAR);
    assert.equal(atLast.notes.find(n=>n.id==='b2').start,2*BAR);
    const first=appendSongSection(project,id,1,{beforeBar:1});
    assert.equal(first.sections[0].start,0);
  }
  const partial=appendSongSection(project,'intro',1,{beforeBar:1});
  const next=appendSongSection(partial,'bridge',1,{beforeBar:2});
  assert.deepEqual(next.sections.map(s=>[s.type,s.start,s.lengthTicks]),[['intro',0,BAR],['bridge',BAR,BAR]]);
  for (const n of [undefined,0,-1,1.1,3,'2',Infinity]) {
    assert.throws(()=>appendSongSection(project,'verse',1,{beforeBar:n}),/место для части/);
  }
});

test('seven-bar verses and choruses retain exact notes and marker splits when inserted in other meters',()=>{
  const notesInMidiOrder=notes=>shape([...notes].sort((a,b)=>a.start-b.start ||
    a.part.localeCompare(b.part) || a.pitch-b.pitch),0);
  for (const [numerator,denominator] of [[3,4],[1,5],[1,30],[1,32]]) {
    const timeSignature={numerator,denominator};
    const bar=ticksPerBar(timeSignature),cut=2*bar,added=7*bar,end=4*bar-7;
    const source={...project,timeSignature,lengthTicks:end,bars:4,
      notes:[note('k','keys',62,3,7,72),note('b','bass',38,cut-5,11,81),
        note('d','drums',36,cut-1,3,96),note('v','violin',77,cut,9,72),
        note('tail','keys',65,end-1,1,79)],
      sections:[{type:'intro',label:'Вступление',start:0,lengthTicks:end}]};
    const initial=JSON.stringify(source);
    for (const type of ['verse','chorus']) {
      for (const where of ['end',{beforeBar:3}]) {
        const start=where==='end'?end:cut;
        const out=appendSongSection(source,type,7,where);
        assert.equal(out.bars,11);
        assert.equal(out.lengthTicks,end+added);
        assert.deepEqual(out.timeSignature,timeSignature);
        assert.deepEqual(out.sections.map(s=>[s.type,s.start,s.lengthTicks]),where==='end' ?
          [['intro',0,end],[type,end,added]] : [['intro',0,cut],[type,cut,added],['intro',cut+added,end-cut]]);
        assert(out.notes.some(n=>n.start>=start && n.start<start+added));
        assert(out.notes.every(n=>Number.isInteger(n.start) && Number.isInteger(n.duration) &&
          n.duration>0 && n.start>=0 && n.start+n.duration<=out.lengthTicks));
        if (where!=='end') {
          assert.equal(out.notes.find(n=>n.id==='b').duration,5);
          assert(out.notes.some(n=>n.part==='bass' && n.start===cut+added && n.duration===6));
          assert.equal(out.notes.find(n=>n.id==='d').duration,1);
          assert.equal(out.notes.find(n=>n.id==='v').start,cut+added);
          assert.equal(out.notes.find(n=>n.id==='tail').start,end+added-1);
        }
        const midi=decodeMidi(encodeMidi(out.notes,out.bpm,out.lengthTicks,out.sections,timeSignature));
        assert.deepEqual(midi.timeSignature,timeSignature);
        assert.deepEqual(midi.sections,out.sections);
        assert.equal(midi.lengthTicks,out.lengthTicks);
        assert.deepEqual(notesInMidiOrder(midi.notes),notesInMidiOrder(out.notes));
      }
    }
    assert.equal(JSON.stringify(source),initial);
  }
});

test('continuations count toward the note limit before the new section is committed',()=>{
  const held=Array.from({length:MAX_NOTES/2},(_,id)=>note(id,'keys',60,0,BAR+1,91));
  const source={...project,notes:held,lengthTicks:2*BAR};
  assert.throws(()=>appendSongSection(source,'verse',1,{beforeBar:2}),/места для нот/);
  assert.equal(source.notes.length,MAX_NOTES/2);
  assert.equal(source.notes[0].duration,BAR+1);
});

test('layered section markers fill gaps without overwriting an existing section',()=>{
  const marker=(type,start,end)=>({type,label:SECTION_TYPES.find(s=>s.id===type).label,start,lengthTicks:end-start});
  const existing=[marker('intro',20,40),marker('chorus',50,70)];
  const incoming=[marker('verse',10,60),marker('bridge',60,65),marker('outro',65,130)];
  const snapshot=JSON.stringify([existing,incoming]);
  assert.deepEqual(mergeLayerSections(existing,incoming,100),[
    marker('verse',10,20),existing[0],marker('verse',40,50),existing[1],marker('outro',70,100)
  ]);
  assert.deepEqual(mergeLayerSections(existing,[marker('verse',0,20),marker('outro',24,30)],100),
    [marker('verse',0,20),...existing]);
  assert.deepEqual(mergeLayerSections(existing,[marker('verse',20,40),marker('outro',50,70)],70),existing);
  assert.deepEqual(mergeLayerSections(undefined,incoming,55),[marker('verse',10,55)]);
  assert.deepEqual(mergeLayerSections(existing,undefined,70),existing);
  assert.equal(JSON.stringify([existing,incoming]),snapshot);
});
