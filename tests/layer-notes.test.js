const test=require('node:test');
const assert=require('node:assert/strict');
const {layerNotes}=require('../mobile/layerNotes');
const {encodeMidi,decodeMidi}=require('../mobile/engine');

test('overdubbing keeps existing notes and fills only the gaps for the same pitch and instrument',()=>{
  const original=[{part:'keys',pitch:60,start:120,duration:120,velocity:91,id:1}];
  const incoming=[
    {part:'keys',pitch:60,start:0,duration:360,velocity:75,id:1},
    {...original[0]},
    {part:'bass',pitch:60,start:0,duration:360,velocity:83,id:2}
  ];
  const notes=layerNotes(original,incoming);
  assert.deepEqual(notes.map(n=>[n.part,n.start,n.duration,n.velocity]),[
    ['keys',120,120,91],['keys',0,120,75],['keys',240,120,75],['bass',0,360,83]
  ]);
  assert.equal(new Set(notes.map(n=>n.id)).size,notes.length);
  assert.equal(original.length,1);
  const midi=decodeMidi(encodeMidi(notes,120,1920));
  assert.equal(midi.lengthTicks,1920);
  assert.equal(midi.notes.length,4);
});
