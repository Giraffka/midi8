const test=require('node:test');
const assert=require('node:assert/strict');
const {PARTS,PPQ,requestArrangement,formatArrangementPrompt,encodeMidi,decodeMidi,repeatPhrase}=require('../mobile/engine');
const {arrangeGeneratedSections}=require('../mobile/generatedSections');

const description='Только скрипка. Сначала куплет, затем припев и снова куплет. Размер 3/4, длительность 12 тактов.';
const request={apiKey:'test-key',prompt:description,inferFromPrompt:true,promptParameters:{}};
const triple={numerator:3,denominator:4};
const structure=['verse','chorus','verse'];

function track(sourceBars,step) {
  return {patterns:[[[0,step,1,84]]],order:Array(sourceBars).fill(0)};
}

function answer(t,makeMusic) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    const body=JSON.parse(init.body);
    calls.push(body);
    const music=makeMusic(body.text.format.schema);
    return {ok:true,json:async()=>({status:'completed',output:[{type:'message',role:'assistant',
      content:[{type:'output_text',text:JSON.stringify(music)}]}]})};
  });
  return calls;
}

function violinPhrase(schema) {
  const sourceBars=schema.properties.violin.properties.order.minItems;
  return {genre:'ballad',key:9,mode:'minor',bpm:90,timeSignature:triple,duration:{unit:'bars',value:12},
    sectionTypes:structure,...Object.fromEntries(PARTS.map(({id})=>[id,null])),violin:track(sourceBars,8)};
}

test('an unchecked prompt can choose a solo instrument, meter, length and ordered repeated sections',async t=>{
  const sent=answer(t,violinPhrase);
  const phrase=await requestArrangement({...request,instruments:[],sectionTypes:[]});
  const body=sent[0];
  assert.equal(body.input,description);
  assert.equal(formatArrangementPrompt(description,{},undefined,undefined,[],undefined,[]),body.input);
  for (const {id} of PARTS) assert.ok(body.text.format.schema.properties[id].type.includes('null'),id);
  assert.deepEqual(phrase.timeSignature,triple);
  assert.equal(phrase.targetBars,12);
  assert.deepEqual(phrase.sectionTypes,structure);
  assert.deepEqual([...new Set(phrase.notes.map(note=>note.part))],['violin']);
  assert.equal(phrase.notes[0].start,2*PPQ);
  assert.equal(phrase.lengthTicks,phrase.notes.length*3*PPQ);
  const song=arrangeGeneratedSections({...phrase,lengthTicks:phrase.targetBars*3*PPQ},phrase.sectionTypes,phrase,true);
  const midi=decodeMidi(encodeMidi(song.notes,song.bpm,song.lengthTicks,song.sections,song.timeSignature));
  assert.deepEqual(midi.sections.map(section=>section.type),structure);
  assert.equal(midi.lengthTicks,12*3*PPQ);
  assert.deepEqual(midi.timeSignature,triple);
  assert.equal(sent.length,1);
});

test('partial manual choices override conflicting prose and leave the other choices to the model',async t=>{
  const chosen={instruments:['bass'],timeSignature:{numerator:5,denominator:8},promptParameters:{bpm:130}};
  const sent=answer(t,schema=>{
    const n=schema.properties.bass.properties.order.minItems;
    return {genre:'custom',key:2,mode:'major',bpm:90,bass:track(n,12),violin:track(n,2),
      timeSignature:triple,sectionTypes:['outro'],duration:{unit:'seconds',value:19}};
  });
  const phrase=await requestArrangement({...request,...chosen});
  const {input,text}=sent[0];
  assert.equal(input,formatArrangementPrompt(description,chosen.promptParameters,null,null,chosen.instruments,null,[],chosen.timeSignature));
  assert.match(input,/Инструменты — Бас/);
  assert.match(input,/Размер — 5\/8/);
  assert.match(input,/Темп — 130 BPM/);
  assert.doesNotMatch(input,/Длительность —|Структура —/);
  assert.equal(text.format.schema.properties.violin,undefined);
  assert.equal(text.format.schema.properties.timeSignature,undefined);
  assert.deepEqual(phrase.timeSignature,chosen.timeSignature);
  assert.equal(phrase.bpm,130);
  assert.equal(phrase.durationSeconds,19);
  assert.deepEqual(phrase.sectionTypes,['outro']);
  assert.deepEqual([...new Set(phrase.notes.map(note=>note.part))],['bass']);
  assert.equal(phrase.notes[0].start,3*PPQ/2);
});

test('explicit bar count and section selection take precedence while instrumentation stays automatic',async t=>{
  const sent=answer(t,violinPhrase);
  const phrase=await requestArrangement({...request,bars:3,sectionTypes:['intro','outro']});
  const {input,text}=sent[0];
  assert.match(input,/Длительность — 3 такта/);
  assert.match(input,/Структура — Вступление → Концовка/);
  assert.doesNotMatch(input,/Инструменты —|Размер —/);
  assert.equal(text.format.schema.properties.duration,undefined);
  assert.equal(text.format.schema.properties.sectionTypes,undefined);
  assert.equal(phrase.targetBars,3);
  assert.deepEqual(phrase.sectionTypes,['intro','outro']);
  assert.deepEqual(phrase.timeSignature,triple);
});

test('model-chosen timing and parts still obey the project limits',async t=>{
  let change;
  answer(t,schema=>({...violinPhrase(schema),...change}));
  for (change of [
    {duration:{unit:'bars',value:1025}},
    {duration:{unit:'seconds',value:-1}},
    {timeSignature:{numerator:0,denominator:4}},
    {sectionTypes:['typo']},
    {violin:null}
  ]) await assert.rejects(requestArrangement(request));
});

test('a one-bar inferred duration keeps the first chord when the model places it in a later source bar',async t=>{
  answer(t,schema=>{
    const music=violinPhrase(schema);
    music.duration={unit:'bars',value:1};
    music.sectionTypes=[];
    music.violin=null;
    music.keys={patterns:[[],[[0,0,12,90],[2,0,12,84]]],order:[0,0,1,0,0,0,0,0]};
    return music;
  });
  const phrase=await requestArrangement(request);
  const barTicks=3*PPQ;
  assert.ok(phrase.notes.every(n=>n.start>=2*barTicks));
  const song=repeatPhrase(phrase,phrase.lengthTicks/barTicks,null,null,phrase.targetBars);
  assert.equal(song.lengthTicks,barTicks);
  assert.deepEqual(song.notes,phrase.notes.map(n=>({...n,start:0})));
});

test('the model cannot leave an explicitly checked instrument silent while composing another',async t=>{
  answer(t,schema=>({...violinPhrase(schema),
    bass:{patterns:[[]],order:Array(schema.properties.bass.properties.order.minItems).fill(0)}}));
  await assert.rejects(requestArrangement({...request,instruments:['bass','violin']}),/без нот/);
});
