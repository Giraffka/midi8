const test = require('node:test');
const assert = require('node:assert/strict');
const {requestArrangement, formatArrangementPrompt, repeatPhrase, encodeMidi, decodeMidi, generateArrangement, maxDurationSeconds,
  MAX_BARS, BAR_TICKS, PPQ} = require('../mobile/engine');
const {prepareWave, RATE} = require('../mobile/synth');

function mockComposition(t, keyboardOrder = [0]) {
  const order = keyboardOrder.map(() => 0);
  const keyboardPatterns = [[[2, 0, 16, 70]], [[4, 0, 16, 95]]];
  const music = {
    genre: 'ballad', key: 9, mode: 'minor', bpm: 91,
    drums: {patterns: [[]], order},
    bass: {patterns: [[[0, 0, 16, 84]]], order},
    keys: {patterns: keyboardPatterns.slice(0, Math.max(...keyboardOrder) + 1), order: keyboardOrder},
    violin: {patterns: [[[4, 8, 4, 77]]], order},
    guitar1: {patterns: [[[0,0,3,89],[4,0,3,83]]], order},
    guitar2: {patterns: [[[4,4,2,97,1]]], order}
  };
  const content = [{type: 'output_text', text: JSON.stringify(music)}];
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({status: 'completed', output: [{type: 'message', role: 'assistant', content}]})
  }));
  return () => JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
}

const request = {apiKey: 'test-key', prompt: 'Баллада в ля миноре без ударных', bars: 1};

test('automatic parameters follow the description even when a previous project has different settings', async t => {
  const sent = mockComposition(t);
  const {genre, key, mode, bpm, notes} = await requestArrangement({
    ...request, genre: 'doom', key: 0, mode: 'major', bpm: 48, promptParameters: {}
  });
  assert.ok(sent().input.includes(request.prompt));
  assert.doesNotMatch(sent().input, /Жанр —|Тоника —|Лад —|Темп —/);
  assert.deepEqual({genre, key, mode, bpm}, {genre: 'ballad', key: 9, mode: 'minor', bpm: 91});
  assert.deepEqual(Object.fromEntries(notes.map(n => [n.part, n.pitch])), {keys: 72, bass: 45, violin: 88,guitar1:64,guitar2:77});
});

test('manual C major and tempo reach the request, the rendered pitches and the MIDI export', async t => {
  const sent = mockComposition(t);
  const manual = {genre: 'doom', key: 0, mode: 'major', bpm: 66};
  const {genre, key, mode, bpm, notes, lengthTicks} = await requestArrangement({...request, promptParameters: manual});
  for (const line of [request.prompt, 'Жанр — Дум-метал', 'Тоника — До', 'Лад — мажор', 'Темп — 66 BPM']) {
    assert.ok(sent().input.split('\n').includes(line), line);
  }
  assert.deepEqual({genre, key, mode, bpm}, manual);
  const midi = decodeMidi(encodeMidi(notes, bpm, lengthTicks));
  assert.equal(midi.bpm, 66);
  assert.equal(midi.lengthTicks, BAR_TICKS);
  const expected = {
    keys: [64, 0, BAR_TICKS, 70], bass: [36, 0, BAR_TICKS, 84],
    violin: [79, BAR_TICKS / 2, BAR_TICKS / 4, 77],
    guitar1:[55,0,360,83],guitar2:[68,480,240,97]
  };
  for (const trackNotes of [notes, midi.notes]) {
    assert.deepEqual(Object.fromEntries(trackNotes.map(n => [n.part, [n.pitch, n.start, n.duration, n.velocity]])), expected);
  }
});

test('selected instruments control the displayed prompt, the schema and the decoded notes', async t => {
  const sent = mockComposition(t); // The response intentionally includes extra tracks.
  const {notes} = await requestArrangement({...request, instruments: ['violin', 'keys', 'violin']});
  assert.ok(sent().input.split('\n').includes('Инструменты — Клавиши, Скрипка'));
  const schema = sent().text.format.schema;
  assert.deepEqual(schema.required, ['genre','key','mode','bpm','keys','violin']);
  assert.equal(schema.properties.drums, undefined);
  assert.equal(schema.properties.bass, undefined);
  assert.deepEqual(notes.map(n => n.part), ['keys', 'violin']);
  const {notes: solo} = await requestArrangement({...request, instruments: ['violin']});
  assert.deepEqual(solo.map(n => n.part), ['violin']);
});

test('GPT can write each guitar alone or both together as a rhythm chord and an independent lead',async t=>{
  const sent=mockComposition(t);
  for (const instruments of [['guitar2'],['guitar1'],['guitar1','guitar2']]) {
    const phrase=await requestArrangement({...request,instruments,promptParameters:{key:0,mode:'major'}});
    const body=sent();
    assert.deepEqual(body.text.format.schema.required,['genre','key','mode','bpm',...instruments]);
    assert.deepEqual([...new Set(phrase.notes.map(n=>n.part))],instruments);
    assert.ok(body.input.includes('Инструменты — '+instruments.map(id=>id==='guitar1'?'Гитара 1':'Гитара 2').join(', ')));
    if (instruments.includes('guitar1')) {
      assert.match(body.instructions,/Guitar 1 is the rhythm guitar/);
      assert.deepEqual(phrase.notes.filter(n=>n.part==='guitar1').map(n=>[n.pitch,n.start]),[[48,0],[55,0]]);
    }
    if (instruments.includes('guitar2')) {
      assert.match(body.instructions,/Guitar 2 is the lead guitar/);
      assert.deepEqual(phrase.notes.filter(n=>n.part==='guitar2').map(n=>[n.pitch,n.start]),[[68,480]]);
    }
  }
});

test('selected song sections keep the same order and proportions in the preview and timed GPT request', async t => {
  const sent=mockComposition(t,[0,0,0,0,1,1,1,1]);
  const sectionTypes=['chorus','intro','verse','verse','outro'];
  const prompt='Только бридж на пустой сцене';
  const instruments=['keys'];
  await requestArrangement({...request,prompt,instruments,bars:8,durationMinutes:4,sectionTypes});
  const body=sent();
  // A time preset has an eight-bar source regardless of the last bar count in the form.
  assert.equal(body.input,formatArrangementPrompt(prompt,{},2,4,instruments,undefined,sectionTypes));
  assert.ok(body.input.split('\n').includes('Структура — Вступление → Куплет → Припев → Концовка'));
  assert.ok(body.input.split('\n').includes('Пропорции длительностей частей — 1:2:2:1'));
  assert.match(body.instructions,/exactly 8 source bars/);
  assert.doesNotMatch(body.instructions,/Bars 1–4 are the main theme A/);
  assert.equal(body.text.format.schema.properties.keys.properties.order.minItems,8);
});

test('a one-bar or one-second request supports multiple sections, a single section, and no selection', async t => {
  const sent=mockComposition(t);
  const single=Object.freeze(['breakdown']);
  await requestArrangement({...request,sectionTypes:single});
  assert.ok(sent().input.split('\n').includes('Структура — Брейкдаун'));
  assert.doesNotMatch(sent().input,/Пропорции длительностей/);
  await requestArrangement({...request,durationSeconds:1,sectionTypes:['outro','intro']});
  assert.ok(sent().input.includes('Длительность — 0 мин 1 с'));
  assert.ok(sent().input.includes('Вступление → Концовка'));
  assert.match(sent().instructions,/shorter than a bar/);
  await requestArrangement(request);
  const automatic=sent();
  await requestArrangement({...request,sectionTypes:[]});
  assert.deepEqual(sent(),automatic);
  assert.doesNotMatch(automatic.input,/Структура —/);
  const calls=globalThis.fetch.mock.callCount();
  for (const invalid of [['typo'],'verse']) {
    await assert.rejects(requestArrangement({...request,sectionTypes:invalid}),/тип части песни/);
  }
  assert.equal(globalThis.fetch.mock.callCount(),calls);
});

test('an eight-bar call and response becomes a three-, four- or five-minute arrangement with a cadence', async t => {
  const sent = mockComposition(t, [0, 0, 0, 0, 1, 1, 1, 1]);
  for (const minutes of [3, 4, 5]) {
    const phrase = await requestArrangement({...request, bars: 8, durationMinutes: minutes});
    assert.ok(sent().input.includes('Длительность — ' + minutes + ' мин'));
    const {notes, lengthTicks, bpm} = repeatPhrase(phrase, 8, minutes);
    const keys = notes.filter(n => n.part === 'keys');
    const fullBars = Math.floor(lengthTicks / BAR_TICKS);
    assert.equal(lengthTicks, minutes * 91 * PPQ);
    assert.equal(bpm, 91);
    assert.deepEqual([0, 4, 8, 12].map(bar => keys[bar].pitch), [72, 72, 76, 76]);
    assert.deepEqual(keys.slice(fullBars - 8, fullBars).map(n => n.pitch), [72, 72, 72, 72, 76, 76, 76, 76]);
    assert.equal(keys.at(-1).start + keys.at(-1).duration, lengthTicks);
    assert.ok(notes.every(n => n.part !== 'drums'));
  }
});

test('identical four-bar halves preserve every attack and accent through a partial final bar', async t => {
  mockComposition(t, [0, 1, 1, 0, 0, 1, 1, 0]);
  const phrase = await requestArrangement({...request, bars: 8, durationMinutes: 3});
  const {notes, lengthTicks} = repeatPhrase(phrase, 8, 3);
  const keys = notes.filter(n => n.part === 'keys');
  assert.equal(keys.length, Math.ceil(lengthTicks / BAR_TICKS));
  for (const [bar, note] of keys.entries()) {
    const start = bar * BAR_TICKS;
    const expected = [[72, 70], [76, 95], [76, 95], [72, 70]][bar % 4];
    assert.deepEqual([note.pitch, note.velocity], expected);
    assert.equal(note.start, start);
    assert.equal(note.duration, Math.min(BAR_TICKS, lengthTicks - start));
  }
});

test('custom time ends at the requested second in the editor, MIDI timeline and rendered audio', () => {
  for (const [genre,bpm,durationSeconds] of [['metal',137,77],['doom',30,1],['rock',300,5],['hiphop',86,19]]) {
    const out=generateArrangement({genre,bpm,durationSeconds,instruments:['violin']});
    const expected=durationSeconds*bpm*PPQ/60;
    assert.equal(out.lengthTicks,expected);
    assert.ok(out.notes.length>0);
    assert.ok(out.notes.every(n=>n.start>=0 && n.duration>0 && n.start+n.duration<=expected));
    const midi=decodeMidi(encodeMidi(out.notes,bpm,out.lengthTicks));
    assert.equal(midi.lengthTicks,expected);
    assert.equal(prepareWave(midi.notes,midi.bpm,midi.lengthTicks).frames,durationSeconds*RATE);
  }
});

test('one request carries the requested clock time; locked or returned tempo determines final ticks', async t => {
  const sent=mockComposition(t,[0,0,0,0,1,1,1,1]);
  for (const [settings,bpm] of [[{},91],[{bpm:137},137]]) {
    const calls=globalThis.fetch.mock.callCount();
    const phrase=await requestArrangement({...request,bars:8,durationSeconds:77,promptParameters:settings});
    assert.equal(globalThis.fetch.mock.callCount(),calls+1);
    assert.match(sent().input,/Длительность — 1 мин 17 с/);
    assert.equal(phrase.bpm,bpm);
    const out=repeatPhrase(phrase,8,null,77);
    assert.equal(out.lengthTicks,77*bpm*PPQ/60);
    assert.ok(out.notes.every(n=>n.start+n.duration<=out.lengthTicks));
    assert.equal(prepareWave(out.notes,bpm,out.lengthTicks).frames,77*RATE);
  }
});

test('arbitrary project-length limits follow tempo, free space, and the actual note count', async t => {
  const bpm=30, seconds=maxDurationSeconds(bpm);
  const sparse={genre:'doom',bpm,instruments:['violin']};
  assert.equal(seconds,8192);
  assert.equal(generateArrangement({...sparse,durationSeconds:seconds}).lengthTicks,MAX_BARS*BAR_TICKS);
  assert.throws(()=>generateArrangement({...sparse,durationSeconds:seconds+1}),/1024/);
  const offset=MAX_BARS*BAR_TICKS-PPQ;
  assert.equal(maxDurationSeconds(bpm,offset),2);
  const appended=generateArrangement({...sparse,durationSeconds:2,offset});
  assert.ok(appended.notes.every(n=>n.start>=offset && n.start+n.duration<=MAX_BARS*BAR_TICKS));
  assert.throws(()=>generateArrangement({...sparse,durationSeconds:3,offset}),/1024/);
  for (const invalid of [0,-1,1.5,NaN,Infinity,'13']) {
    assert.throws(()=>generateArrangement({...sparse,durationSeconds:invalid}),/секунд/);
  }
  const sent=mockComposition(t,[0,0,0,0,1,1,1,1]);
  await assert.rejects(requestArrangement({...request,bars:8,durationSeconds:seconds+1}),/1024/);
  await assert.rejects(requestArrangement({...request,bars:8,durationSeconds:2000,promptParameters:{bpm:128}}),/1024/);
  assert.equal(globalThis.fetch.mock.callCount(),0);
  await requestArrangement({...request,bars:8,durationSeconds:2000});
  assert.equal(sent().text.format.schema.properties.bpm.maximum,122);
  const dense=Array.from({length:64},(_,i)=>({part:'keys',pitch:30+i,start:0,duration:120,velocity:85}));
  assert.throws(()=>repeatPhrase({bpm,notes:dense},1,null,seconds),/60000/);
});

test('a custom excerpt shorter than the opening rest retains its first written chord', () => {
  const notes=[60,64,67].map((pitch,index)=>({id:index+1,part:'keys',pitch,start:960,duration:960,velocity:87}));
  const out=repeatPhrase({notes,bpm:60},1,null,1);
  assert.deepEqual(out.notes,notes.map(n=>({...n,start:0,duration:PPQ})));
});
