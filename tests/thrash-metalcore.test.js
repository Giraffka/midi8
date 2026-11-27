const test=require('node:test');
const assert=require('node:assert/strict');
const {generateArrangement,GENRES,PARTS,BAR_TICKS,PPQ}=require('../mobile/engine');

test('the genre menu keeps its original eleven choices and appends the next eight in order',()=>{
  const expected=['metal','death','heavy','black','groove','ballad','sludge','doom','nu','dnb','prog',
    'rock','funk','hiphop','house','bossa','soul','thrash','metalcore'];
  assert.deepEqual(GENRES.slice(0,expected.length).map(genre=>genre.id),expected);
});

test('thrash offbeats and metalcore half-time snares anchor distinct riffs with space for the lead',()=>{
  for (const [genre,bpm,backbeat] of [['thrash',184,[2,6,10,14]],['metalcore',152,[8]]]) {
    for (let seed=0;seed<12;seed++) {
      const options={genre,seed,bars:8,mode:'minor',key:9};
      const out=generateArrangement(options);
      assert.equal(out.bpm,bpm);
      const snares=out.notes.filter(n=>n.part==='drums' && n.pitch===38 && n.start<BAR_TICKS);
      assert.deepEqual(snares.map(n=>n.start/(PPQ/4)),backbeat);
      const top=out.notes.filter(n=>n.part==='violin'),keys=out.notes.filter(n=>n.part==='keys');
      assert(Math.max(...keys.map(n=>n.pitch))<Math.min(...top.map(n=>n.pitch)));
      assert(top.reduce((total,n)=>total+n.duration,0)<out.lengthTicks*.6);
      for (const timeSignature of [{numerator:3,denominator:4},{numerator:1,denominator:5}]) {
        const take=generateArrangement({...options,timeSignature});
        assert.equal(take.lengthTicks,8*4*PPQ*timeSignature.numerator/timeSignature.denominator);
        assert.deepEqual(new Set(take.notes.map(n=>n.part)),new Set(PARTS.map(p=>p.id)));
        assert(take.notes.every(n=>n.duration>0 && n.start+n.duration<=take.lengthTicks));
      }
    }
  }
});
