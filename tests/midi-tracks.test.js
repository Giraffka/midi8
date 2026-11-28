const test = require('node:test');
const assert = require('node:assert/strict');
const {encodeMidi, decodeMidi, inspectMidi, materializeMidi, makeNote, BAR_TICKS, MAX_NOTES} = require('../mobile/engine');

function midiWithTracks(...tracks) {
  const header = Buffer.from([77,84,104,100,0,0,0,6,0,tracks.length===1?0:1,0,tracks.length,1,224]);
  const chunks = tracks.map(events => {
    const contents = Buffer.from([...events,0,255,47,0]);
    const prefix = Buffer.from([77,84,114,107,0,0,0,0]);
    prefix.writeUInt32BE(contents.length,4);
    return Buffer.concat([prefix,contents]);
  });
  return Buffer.concat([header,...chunks]);
}

test('solo violin exports exactly one instrument with its GM program and channel', () => {
  const note = makeNote('violin', 76, 0, 480, 97);
  const file = Buffer.from(encodeMidi([note], 125, 2*BAR_TICKS));
  assert.equal(file.readUInt16BE(8), 1);
  assert.equal(file.readUInt16BE(10), 2); // Conductor and Violin.
  const violinOffset = 14+8+file.readUInt32BE(18);
  const track = file.subarray(violinOffset+8);
  assert.deepEqual([...track.subarray(0,10)], [0,255,3,6,...Buffer.from('Violin')]);
  assert.deepEqual([...track.subarray(10,17)], [0,0xc2,40,0,0x92,76,97]);
  const decoded = decodeMidi(file);
  assert.deepEqual(decoded.notes, [{...note, id: decoded.notes[0].id}]);
  assert.equal(decoded.bpm,125);
  assert.equal(decoded.lengthTicks,2*BAR_TICKS);
  const silent = Buffer.from(encodeMidi([], 125, BAR_TICKS));
  assert.equal(silent.readUInt16BE(10),1);
  assert.deepEqual(decodeMidi(silent).notes,[]);
  assert.equal(decodeMidi(silent).lengthTicks,BAR_TICKS);
});

test('GM violin works on every melodic channel; the percussion channel always remains drums', () => {
  for (let ch=0; ch<16; ch++) {
    const file = midiWithTracks([
      0,0xc0+ch,40, 0,0x90+ch,64,89,
      6,0xc0+ch,33, 0,0x90+ch,45,80,
      6,0x80+ch,64,0, 0,0x80+ch,45,0
    ]);
    const decoded = decodeMidi(file).notes;
    assert.deepEqual(decoded.map(n=>[n.part,n.start,n.duration]), [
      [ch===9?'drums':'violin',0,12], [ch===9?'drums':'bass',6,6]
    ]);
  }
});

test('type 1 program changes follow channel time; old files without a violin program stay unchanged', () => {
  const externalPrograms = midiWithTracks(
    [100,0x97,71,90, 20,0x87,71,0],
    [0,0xc7,40]
  );
  assert.equal(decodeMidi(externalPrograms).notes[0].part,'violin');
  const legacy = midiWithTracks([], [0,0x92,68,90, 20,0x82,68,0], [0,0xc1,35, 0,0x91,40,79, 20,0x81,40,0]);
  assert.deepEqual(decodeMidi(legacy).notes.map(n=>n.part),['keys','bass']);
});

function nameEvent(type,name) {
  const bytes=Buffer.from(name);
  assert.ok(bytes.length<128);
  return [0,255,type,bytes.length,...bytes];
}

test('two Guitar tracks survive Cubase-style renaming or removal of both SMF track titles',()=>{
  const first=makeNote('guitar1',55,0,960,79),second=makeNote('guitar2',55,120,360,113);
  const bytes=Buffer.from(encodeMidi([first,second],91,BAR_TICKS));
  assert.equal(bytes.readUInt16BE(10),3);
  let offset=14+8+bytes.readUInt32BE(18);
  for (const [part,channel,program] of [['Guitar 1',3,27],['Guitar 2',4,29]]) {
    const track=offset+8;
    assert.equal(bytes.toString('ascii',track+4,track+4+part.length),part);
    assert.deepEqual([...bytes.subarray(track+4+part.length,track+7+part.length)],[0,0xc0+channel,program]);
    bytes[track+2]=1; // Change track-name meta to an ordinary text event.
    offset+=8+bytes.readUInt32BE(offset+4);
  }
  const inspected=inspectMidi(bytes);
  assert.deepEqual(inspected.sources.map(s=>[s.trackName,s.channel,s.program,s.suggestedPart]),[
    [null,4,27,'guitar1'],[null,5,29,'guitar2']
  ]);
  const result=decodeMidi(bytes);
  assert.deepEqual(result.notes.map(({id,...note})=>note),[first,second].map(({id,...note})=>note));
  assert.equal(result.bpm,91);assert.equal(result.lengthTicks,BAR_TICKS);
  const [a,b]=inspected.sources;
  assert.deepEqual(materializeMidi(inspected,{[a.id]:'guitar2',[b.id]:'guitar1'}).notes.map(n=>n.part),['guitar2','guitar1']);
});

test('external guitar names, identical GM patches and manual mappings preserve independent performances',()=>{
  const voice=(channel,program,name)=>[...(name?nameEvent(3,name):[]),
    ...(program==null?[]:[0,0xc0+channel,program]),0,0x90+channel,60,90,8,0x80+channel,60,0];
  const paired=inspectMidi(midiWithTracks(voice(7,25),voice(8,25)));
  assert.deepEqual(paired.sources.map(s=>s.suggestedPart),['guitar1','guitar2']);
  const roles=inspectMidi(midiWithTracks(
    voice(0,30,'Ритм-гитара'),voice(1,24,'Lead Guitar'),voice(2,null,'Бас-гитара'),
    voice(3,null,'Гитара № 2'),voice(4,null,'Gtr1'),voice(5,null,'Guitar + Violin'),
    voice(6,33,'Guitar 1'),voice(9,27,'Guitar 1')
  ));
  assert.deepEqual(roles.sources.map(s=>s.suggestedPart),['guitar1','guitar2','bass','guitar2','guitar1',null,'bass','drums']);
});

test('format 0 groups note onsets by channel and active program, including overlaps and running status', () => {
  const inspected=inspectMidi(midiWithTracks([
    ...nameEvent(3,'My Song'),
    0,0x90,60,75, 5,0xc0,40, 0,0x90,60,85, 0,0xc0,7,
    5,0x80,60,0, 5,60,0, 0,0x90,65,95, 5,65,0,
    0,0xc9,40, 0,0x99,38,110, 5,0x89,38,0,
    0,0xc0,40, 0,0x90,71,98, 5,0x80,71,0
  ]));
  const {sources}=inspected;
  assert.deepEqual(sources.map(s=>[s.channel,s.program,s.suggestedPart,s.noteCount]),[
    [1,null,null,1],[1,7,'keys',1],[1,40,'violin',2],[10,40,'drums',1]
  ]);
  assert.equal(new Set(sources.map(s=>s.id)).size,4);
  assert.ok(sources.every(s=>s.trackNumber===1 && s.name==='My Song'));
  const mapping=Object.fromEntries(sources.map(s=>[s.id,s.program===null?'bass':s.channel===1 && s.program===40?'keys':null]));
  const out=materializeMidi(inspected,mapping);
  assert.deepEqual(out.notes.map(n=>[n.part,n.pitch,n.start,n.duration,n.velocity]),[
    ['bass',60,0,10,75],['keys',60,5,10,85],['keys',71,25,5,98]
  ]);
  assert.equal(out.lengthTicks,30);
  assert.throws(()=>materializeMidi(inspected,{[sources[0].id]:'guitar'}),/Неизвестная партия/);
});

test('format 1 keeps distinct tracks, combines track and instrument names and keeps the original timeline on remap', () => {
  const onOff=[0,0x95,64,80,12,0x85,64,0];
  const inspected=inspectMidi(midiWithTracks(
    [0,255,81,3,9,39,192, 90,255,81,3,7,161,32],
    [...nameEvent(3,'Партия A'),...nameEvent(4,'СКРИПКА'),...onOff],
    [...nameEvent(3,'VIOLIN + PIANO'),...onOff],
    [...nameEvent(4,'ELECTRIC BASS'),...onOff],
    [...nameEvent(3,'Keyboard'),...onOff],
    [...nameEvent(3,'Bass Drum'),...onOff],
    [...nameEvent(3,'Bassoon'),...onOff],
    [...nameEvent(3,'Piano'),0,0xc8,29,0,0x98,64,100,30,0x88,64,0]
  ));
  const {sources}=inspected;
  assert.deepEqual(sources.map(s=>s.suggestedPart),['violin',null,'bass','keys','drums',null,'guitar2']);
  assert.deepEqual(sources.map(s=>s.trackNumber),[2,3,4,5,6,7,8]);
  assert.equal(sources[0].name,'Партия A · СКРИПКА');
  assert.equal(sources[0].trackName,'Партия A');
  assert.equal(sources[0].instrumentName,'СКРИПКА');
  assert.equal(sources[0].channel,6);
  const out=materializeMidi(inspected,Object.fromEntries(sources.map(s=>[s.id,s.suggestedPart])));
  assert.deepEqual(out.notes.map(n=>n.part),['violin','bass','keys','drums','guitar2']);
  assert.equal(out.bpm,100);
  assert.equal(out.lengthTicks,90);
  assert.equal(out.tempoChanges,true);
  assert.deepEqual(materializeMidi(inspected,{}),{...out,notes:[]});
});

test('channel-prefixed instrument names identify tracks without programs in format 0', () => {
  const inspected=inspectMidi(midiWithTracks([
    0,255,32,1,2,...nameEvent(4,'FIDDLE'),
    0,255,32,1,3,...nameEvent(4,'РОЯЛЬ'),
    0,0x92,66,90,0,0x93,70,91,5,0x82,66,0,0,0x83,70,0
  ]));
  assert.deepEqual(inspected.sources.map(s=>[s.name,s.channel,s.suggestedPart]),[
    ['FIDDLE',3,'violin'],['РОЯЛЬ',4,'keys']
  ]);
});

test('inspection rejects oversized files, excessive unmatched note-ons and timelines outside editor bounds', () => {
  assert.throws(()=>inspectMidi(new Uint8Array(4*1024*1024+1)),/4 МБ/);
  const huge=Buffer.alloc((MAX_NOTES+1)*4,Buffer.from([0,0x90,67,100]));
  assert.throws(()=>inspectMidi(midiWithTracks(huge)),/60000/);
  assert.throws(()=>inspectMidi(midiWithTracks([0xff,0xff,0xff,0x7f,0x90,60,100])),/1024/);
});
