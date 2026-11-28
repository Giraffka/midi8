const test=require('node:test');
const assert=require('node:assert/strict');
const {PARTS,GENRES,generateArrangement,MAX_NOTES}=require('../mobile/engine');
const {ticksPerBar}=require('../mobile/meter');
const {appendSongSection,SECTION_TYPES}=require('../mobile/songSections');
const {arrangeGeneratedSections}=require('../mobile/generatedSections');

const guitars=['guitar1','guitar2'];
const shape=notes=>notes.map(({start,duration,pitch})=>[start,duration,pitch]);
const lane=(notes,part)=>notes.filter(n=>n.part===part);

test('each genre supplies two independently selectable guitar performances and preserves their notes in the full mix',()=>{
  assert.deepEqual(PARTS.slice(-2).map(p=>[p.id,p.channel,p.program]),[['guitar1',3,27],['guitar2',4,29]]);
  for (const {id:genre} of GENRES) {
    for (const timeSignature of [undefined,{numerator:3,denominator:4},{numerator:1,denominator:5}]) {
      const options={genre,seed:'separate-parts',bars:8,key:6,timeSignature,offset:71};
      const full=generateArrangement(options);
      assert.deepEqual(new Set(full.notes.map(n=>n.part)),new Set(PARTS.map(p=>p.id)));
      const duo=generateArrangement({...options,instruments:guitars});
      assert.deepEqual(new Set(duo.notes.map(n=>n.part)),new Set(guitars));
      for(const id of guitars) {
        const solo=generateArrangement({...options,instruments:[id]});
        assert.equal(solo.lengthTicks,8*ticksPerBar(timeSignature));
        assert.deepEqual(new Set(solo.notes.map(n=>n.part)),new Set([id]));
        assert.deepEqual(shape(solo.notes),shape(lane(full.notes,id)));
        assert.deepEqual(shape(solo.notes),shape(lane(duo.notes,id)));
        for(const n of solo.notes) {
          assert(n.start>=71 && n.duration>0 && n.start+n.duration<=71+solo.lengthTicks);
          assert(Number.isInteger(n.duration) && n.velocity>0 && n.velocity<=127);
          assert(n.pitch>=(id==='guitar1'?40:60) && n.pitch<=(id==='guitar1'?64:83));
        }
      }
      assert.notDeepEqual(shape(lane(duo.notes,'guitar1')),shape(lane(duo.notes,'guitar2')));
    }
  }
});

test('short pickups stay audible at a slow tempo; five-minute full-band sessions fit the note budget',()=>{
  for(const {id:genre} of GENRES) {
    for(const id of guitars) {
      const short=generateArrangement({genre,seed:'tiny',instruments:[id],bpm:30,durationSeconds:1});
      assert.equal(short.lengthTicks,240);
      assert(short.notes.length && short.notes.every(n=>n.start+n.duration<=240));
    }
    const long=generateArrangement({genre,bpm:300,durationMinutes:5,seed:'long'});
    assert.equal(long.lengthTicks,720000);
    assert(long.notes.length<=MAX_NOTES);assert.deepEqual(new Set(long.notes.map(n=>n.part)),new Set(PARTS.map(p=>p.id)));
  }
});

test('guitar-only verses, choruses and other sections keep their two parts on generation and insert',()=>{
  const project={genre:'ballad',key:2,mode:'minor',...generateArrangement({
    genre:'ballad',key:2,instruments:guitars,seed:'two-guitars',bars:32,timeSignature:{numerator:3,denominator:4}
  })};
  const ids=SECTION_TYPES.map(t=>t.id);
  const arranged=arrangeGeneratedSections(project,ids);
  for (const s of arranged.sections) {
    const material=arranged.notes.filter(n=>n.start>=s.start && n.start<s.start+s.lengthTicks);
    assert.deepEqual(new Set(material.map(n=>n.part)),new Set(guitars));
  }
  for(const type of ids) {
    const inserted=appendSongSection(project,type,4,{beforeBar:2});
    const bar=ticksPerBar(project.timeSignature),material=inserted.notes.filter(n=>n.start>=bar && n.start<5*bar);
    assert.deepEqual(new Set(material.map(n=>n.part)),new Set(guitars));
    assert(material.every(n=>n.duration>0 && n.start+n.duration<=5*bar));
  }
});
