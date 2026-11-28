const test=require('node:test');
const assert=require('node:assert/strict');
const {generateArrangement,encodeMidi,decodeMidi,PARTS,GENRES,BAR_TICKS,PPQ}=require('../mobile/engine');
const genres=GENRES.map(genre=>genre.id);

function attacks(notes) {
  return JSON.stringify(notes.map(n=>[n.start,n.pitch]).sort((a,b)=>a[0]-b[0] || a[1]-b[1]));
}
const performed=notes=>notes.map(({part,pitch,start,duration,velocity})=>[part,pitch,start,duration,velocity]);

test('repeated Create produces different single-bar note attacks and pitches in every genre and solo part',t=>{
  let state=12345;
  t.mock.method(Math,'random',()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;});
  for (const genre of genres) {
    for (const {id} of PARTS) {
      const variants=new Set();
      let previous;
      for (let take=0;take<28;take++) {
        const {notes}=generateArrangement({genre,bars:1,key:3,mode:'minor',instruments:[id]});
        assert(notes.length>0 && notes.every(n=>n.part===id));
        const signature=attacks(notes); // Deliberately exclude ID, velocity and even note duration.
        assert.notEqual(signature,previous,genre+' '+id);
        previous=signature;
        variants.add(signature);
      }
      assert(variants.size>=5,genre+' '+id+' has only '+variants.size+' structural variants');
    }
  }
});

test('seeded takes reproduce the same performance and the chosen tonal center transposes all melodic parts together',()=>{
  for (const genre of genres) {
    const options={genre,key:2,mode:'minor',bpm:113,bars:8,seed:'repeatable-take'};
    const a=generateArrangement(options),b=generateArrangement(options);
    assert.deepEqual(performed(a.notes),performed(b.notes));
    const c=generateArrangement({...options,key:3});
    assert.equal(c.notes.length,a.notes.length);
    for (let i=0;i<a.notes.length;i++) {
      const x=a.notes[i],y=c.notes[i];
      assert.equal(x.start,y.start);
      assert.equal(x.duration,y.duration);
      assert.equal((y.pitch-x.pitch+24)%12,x.part==='drums'?0:1);
    }
    const solo=generateArrangement({...options,instruments:['bass']});
    assert.equal(attacks(solo.notes),attacks(a.notes.filter(n=>n.part==='bass')));
    assert.equal(a.bpm,113);
    assert.equal(a.lengthTicks,8*BAR_TICKS);
  }
});

test('different takes change multi-bar harmony and retain the defining kick and snare landmarks',()=>{
  for (const genre of genres) {
    const cycles=new Set();
    for (let i=0;i<24;i++) {
      const {notes}=generateArrangement({genre,seed:i,bars:8,key:0,mode:'major'});
      const roots=Array.from({length:8},(_,bar)=>notes.filter(n=>n.part==='bass' && Math.floor(n.start/BAR_TICKS)===bar)
        .sort((a,b)=>a.start-b.start)[0].pitch%12);
      cycles.add(roots.join(','));
      const drum=notes.filter(n=>n.part==='drums' && n.start<BAR_TICKS);
      if (genre==='house') assert.deepEqual(drum.filter(n=>n.pitch===36).map(n=>n.start),[0,PPQ,2*PPQ,3*PPQ]);
      if (genre==='dnb') for(const step of [4,12]) assert(drum.some(n=>n.pitch===38 && n.start===step*PPQ/4));
      if (genre==='doom') assert(drum.some(n=>n.pitch===38 && n.start===2*PPQ));
    }
    assert(cycles.size>=3,genre+' must have distinct progressions');
  }
});

test('fast two-step and metal presets leave room for the lead and share kick accents with the bass',()=>{
  for (const [genre,bpm,firstKicks] of [['dnb',187,[0,3,10,14]],['metal',144,[0,3,6,7,8,11,14,15]]]) {
    const take=generateArrangement({genre,bpm,key:9,mode:'minor',bars:8,seed:'midi8-genre-check'});
    const part=id=>take.notes.filter(n=>n.part===id);
    const kicks=part('drums').filter(n=>n.pitch===36);
    assert.deepEqual(kicks.filter(n=>n.start<BAR_TICKS).map(n=>n.start/(PPQ/4)),firstKicks);
    const kickStarts=new Set(kicks.map(n=>n.start));
    const bass=part('bass'), keys=part('keys'), melody=part('violin');
    assert(bass.filter(n=>kickStarts.has(n.start)).length>=bass.length*.85);
    assert(Math.max(...keys.map(n=>n.pitch))<Math.min(...melody.map(n=>n.pitch)));
    const melodyTime=melody.reduce((total,n)=>total+n.duration,0);
    assert(melodyTime>=take.lengthTicks/4 && melodyTime<=take.lengthTicks/2);
    if (genre==='dnb') assert(keys.length<=6*8,'short keyboard stabs leave space for the break');
  }
});

test('triadic leads and keyboard parts respect the chosen scale through all chord changes',()=>{
  for (const genre of ['metal','dnb']) {
    for (const [mode,scale] of [['minor',[0,2,3,5,7,8,10]],['major',[0,2,4,5,7,9,11]]]) {
      for (let key=0;key<12;key++) {
        const takes=generateArrangement({genre,mode,key,bars:8,seed:key});
        const active=new Map();
        for (const n of takes.notes.filter(n=>n.part!=='drums').sort((a,b)=>a.start-b.start)) {
          assert(scale.includes((n.pitch-key+12)%12));
          const voice=n.part==='keys' || n.part==='guitar1' ? n.part+'-'+n.pitch : n.part;
          assert(n.start>=(active.get(voice)??0),voice+' overlapped its previous note');
          active.set(voice,n.start+n.duration);
        }
      }
    }
  }
});

test('a new appended take obeys exact offset and fractional-bar duration and survives MIDI round-trip',()=>{
  const offset=BAR_TICKS+77,seconds=31,bpm=147;
  for (const genre of genres) {
    const opts={genre,offset,durationSeconds:seconds,bpm,instruments:['violin','drums']};
    const a=generateArrangement(opts),b=generateArrangement(opts);
    assert.notEqual(attacks(a.notes),attacks(b.notes));
    const end=offset+seconds*bpm*PPQ/60;
    assert.equal(a.lengthTicks,end-offset);
    assert(a.notes.every(n=>n.start>=offset && n.start+n.duration<=end && Number.isInteger(n.duration) && n.duration>0));
    const decoded=decodeMidi(encodeMidi(a.notes,bpm,end));
    assert.equal(decoded.bpm,bpm);assert.equal(decoded.lengthTicks,end);
    assert.deepEqual(new Set(decoded.notes.map(n=>n.part)),new Set(opts.instruments));
  }
});

test('the dice avoids the current genre and fits a custom length at the rolled tempo',()=>{
  const {rollGenre}=require('../mobile/randomGenre');
  const {maxDurationSeconds}=require('../mobile/engine');
  const longest=maxDurationSeconds(30);
  for (const draw of [0,.35,.999]) {
    const take=rollGenre('metal',77,()=>draw);
    assert.notEqual(take.genre,'metal');
    assert.ok(take.key>=0 && take.key<12 && ['minor','major'].includes(take.mode));
    assert.ok(77<=maxDurationSeconds(take.bpm));
    assert.equal(rollGenre('metal',longest,()=>draw).bpm,30);
  }
  assert.equal(rollGenre('metal',longest+1),null);
});
