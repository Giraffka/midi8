const test=require('node:test');
const assert=require('node:assert/strict');
const {requestArrangement,repeatPhrase,formatArrangementPrompt,encodeMidi,decodeMidi,arrangementLength,MAX_BARS,MAX_NOTES}=require('../mobile/engine');
const {ticksPerBar,ticksPerBeat}=require('../mobile/meter');
const {arrangeGeneratedSections}=require('../mobile/generatedSections');

const triple={numerator:3,denominator:4};
const fifth={numerator:1,denominator:5};
const options={apiKey:'test',prompt:'Сохрани фразу и пульс.',promptParameters:{bpm:120}};

function model(t,meter,dense=false) {
  const requests=[];
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    const body=JSON.parse(init.body);
    requests.push(body);
    const bars=body.text.format.schema.properties.keys.properties.order.minItems;
    const order=Array(bars).fill(0);
    const steps=meter.numerator*4;
    const lane=patterns=>({patterns:[patterns],order});
    const pattern=(n,tones)=>Array.from({length:n},(_,i)=>[tones[Math.floor(i/steps)],i%steps,1,95-i%12]);
    const music={bpm:120,key:0,genre:'metal',mode:'minor',
      drums:lane(dense?pattern(36,[36,38,42]):[[36,0,1,88]]),
      keys:lane(dense?pattern(32,[0,2,4]):[[0,steps-1,1,90]]),
      bass:lane(dense?pattern(12,[0]):[[0,0,steps,80]]),
      violin:lane(dense?pattern(12,[4]):[[4,0,1,85]]),
      guitar1:lane(dense?pattern(24,[0,4]):[[0,0,3,88]]),
      guitar2:lane(dense?pattern(12,[2]):[[2,0,1,93]])};
    return {ok:true,json:async()=>({status:'completed',output:[{type:'message',role:'assistant',
      content:[{type:'output_text',text:JSON.stringify(music)}]}]})};
  });
  return requests;
}

test('custom bar counts reach the preview and API, with a bounded source and exact three-beat bars',async t=>{
  const sent=model(t,triple);
  for (const [bars,label] of [[1,'1 такт'],[3,'3 такта'],[13,'13 тактов'],[16,'16 тактов'],[17,'17 тактов'],[21,'21 такт'],[1024,'1024 такта']]) {
    const phrase=await requestArrangement({...options,bars,timeSignature:triple});
    const body=sent.at(-1),sourceBars=bars>16?8:bars;
    assert.equal(body.input,formatArrangementPrompt(options.prompt,options.promptParameters,bars,null,undefined,null,undefined,triple));
    assert.ok(body.input.split('\n').includes('Длительность — '+label));
    assert.ok(body.input.split('\n').includes('Размер — 3/4'));
    assert.match(body.instructions,/Local event starts run from 0 to 11/);
    assert.equal(body.text.format.schema.properties.keys.properties.order.maxItems,sourceBars);
    if (bars>16) assert.ok(body.max_output_tokens<=4000);
    assert.equal(phrase.lengthTicks,sourceBars*1440);
    assert.equal(phrase.notes.find(n=>n.part==='keys').start,1320);
    const out=bars===sourceBars?phrase:repeatPhrase(phrase,sourceBars,null,null,bars);
    assert.equal(out.lengthTicks,bars*1440);
    const midi=decodeMidi(encodeMidi(out.notes,out.bpm,out.lengthTicks,undefined,out.timeSignature));
    assert.equal(midi.lengthTicks,bars*1440);
    assert.deepEqual(midi.timeSignature,triple);
  }
  assert.equal(sent.length,7);
  for (const bars of [0,1.3,MAX_BARS+1]) await assert.rejects(requestArrangement({...options,bars,timeSignature:triple}));
  assert.equal(sent.length,7);
});

test('short, long and timed sections respect the authored fifth-note meter and MIDI end',async t=>{
  const sent=model(t,fifth);
  const sectionTypes=['intro','verse','outro'];
  for (const [bars,durationSeconds] of [[1,undefined],[21,undefined],[1,5]]) {
    const phrase=await requestArrangement({...options,bars,durationSeconds,sectionTypes,timeSignature:fifth});
    const body=sent.at(-1);
    assert.match(body.instructions,/Local event starts run from 0 to 3/);
    assert.match(body.input,/Размер — 1\/5/);
    assert.match(body.input,/Структура — Вступление → Куплет → Концовка/);
    assert.equal(phrase.notes.find(n=>n.part==='keys').start,ticksPerBeat(fifth)*3/4);
    const lengthTicks=arrangementLength(bars,120,null,durationSeconds,fifth);
    const out=arrangeGeneratedSections({...phrase,lengthTicks},sectionTypes,phrase);
    assert.equal(out.lengthTicks,durationSeconds?4800:bars*384);
    assert.deepEqual(out.sections.map(s=>s.type),sectionTypes);
    assert.equal(out.sections.at(-1).start+out.sections.at(-1).lengthTicks,out.lengthTicks);
    if (bars===21) assert.ok(out.sections.every(s=>s.start%ticksPerBar(fifth)===0));
    assert.ok(out.notes.every(n=>n.duration>0 && n.start+n.duration<=out.lengthTicks));
    const midi=decodeMidi(encodeMidi(out.notes,out.bpm,out.lengthTicks,out.sections,fifth));
    assert.equal(midi.lengthTicks,out.lengthTicks);
    assert.deepEqual(midi.timeSignature,fifth);
    assert.deepEqual(midi.sections,out.sections);
  }
});

test('an exceptionally dense 1024-bar loop stays playable with all instruments and a stable repeated pattern',async t=>{
  model(t,triple,true);
  const phrase=await requestArrangement({...options,bars:MAX_BARS,timeSignature:triple});
  const out=repeatPhrase(phrase,8,null,null,MAX_BARS);
  assert.equal(out.lengthTicks,MAX_BARS*ticksPerBar(triple));
  assert.ok(out.notes.length<=MAX_NOTES && out.notes.length>MAX_NOTES*.9);
  assert.equal(new Set(out.notes.map(n=>n.id)).size,out.notes.length);
  const bar=i=>out.notes.filter(n=>Math.floor(n.start/1440)===i).map(n=>[n.part,n.pitch,n.start%1440,n.duration,n.velocity]);
  const first=bar(0);
  assert.equal(new Set(first.map(n=>n[0])).size,6);
  assert.deepEqual(bar(1),first);
  assert.deepEqual(bar(MAX_BARS-1),first);
  assert.ok(out.notes.every(n=>n.start+n.duration<=out.lengthTicks));
});
