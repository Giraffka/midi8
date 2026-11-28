const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Module, createRequire} = require('node:module');
const {encodeMidi,decodeMidi} = require('../mobile/engine');

function storage(t, androidVersion=35) {
  const document=fs.mkdtempSync(path.join(os.tmpdir(),'struny-library-test-'));
  t.after(()=>fs.rmSync(document,{recursive:true,force:true}));
  const io={reads:[],beforeWrite:async()=>{},legacyMoves:0};
  class Entry {
    constructor(...parts) { this.uri=path.join(...parts.map(p=>p.uri??p)); }
    get exists() { return fs.existsSync(this.uri); }
    get name() { return path.basename(this.uri); }
  }
  class File extends Entry {
    async write(content) { await io.beforeWrite(this); fs.writeFileSync(this.uri,content); }
    textSync() { io.reads.push(this.name); return fs.readFileSync(this.uri,'utf8'); }
    async text() { return this.textSync(); }
    async bytes() { return fs.readFileSync(this.uri); }
  }
  class Directory extends Entry {
    create(opts={}) { fs.mkdirSync(this.uri,{recursive:!!opts.idempotent}); }
    delete() { fs.rmSync(this.uri,{recursive:true}); }
    rename(name) { fs.renameSync(this.uri,path.join(path.dirname(this.uri),name)); }
    list() {
      return fs.readdirSync(this.uri,{withFileTypes:true}).map(e=>e.isDirectory()?new Directory(this,e.name):new File(this,e.name));
    }
  }
  const filename=require.resolve('../mobile/projectLibrary');
  const loaded=new Module(filename);
  const native={
    'react-native':{Platform:{OS:'android',Version:androidVersion}},
    'expo-file-system':{Directory,File,Paths:{document}},
    'expo-file-system/legacy':{async moveAsync({from,to}) { fs.renameSync(from,to); io.legacyMoves++; }}
  };
  loaded.require=id=>native[id]??createRequire(filename)(id);
  loaded._compile(fs.readFileSync(filename,'utf8'),filename);
  return {api:loaded.exports,io,document};
}

const project={genre:'metal',key:0,mode:'minor',bpm:111,lengthTicks:1920,bars:1,
  notes:[{id:42,part:'violin',pitch:72,start:30,duration:420,velocity:91}]};

test('both guitar tracks survive a library save and can be added to an older project',async t=>{
  const {api}=storage(t);
  const old=await api.saveProjectSnapshot({name:'До гитар',project});
  const loaded=await api.loadProjectSnapshot(old.id);
  const guitars=['guitar1','guitar2'].map((part,i)=>({id:50+i,part,pitch:52,start:0,duration:240,velocity:80+i}));
  const revised={...loaded,notes:[...loaded.notes,...guitars]};
  const entry=await api.saveProjectSnapshot({name:'С гитарами',project:revised});
  assert.deepEqual(await api.loadProjectSnapshot(entry.id),revised);
  assert.deepEqual(await api.loadProjectSnapshot(old.id),project);
});

test('song sections keep their exact positions in a saved project',async t=>{
  const {api}=storage(t);
  const marked={...project,sections:[{type:'verse',label:'Куплет',start:480,lengthTicks:960}]};
  const entry=await api.saveProjectSnapshot({name:'С куплетом',project:marked});
  assert.deepEqual(await api.loadProjectSnapshot(entry.id),marked);
});

test('imported and edited MIDI retain their written meter, partial last bar and original file',async t=>{
  const {api}=storage(t);
  for (const [numerator,denominator,barTicks] of [[3,4,1440],[1,5,384]]) {
    const timeSignature={numerator,denominator};
    const lengthTicks=3*barTicks+120;
    const original=encodeMidi(project.notes,project.bpm,lengthTicks,undefined,timeSignature);
    const imported=decodeMidi(original);
    const entry=await api.saveProjectSnapshot({name:'Размер '+numerator+'/'+denominator,
      project:{...project,...imported,bars:99},originalBytes:original,originalName:'example.mid'});
    const listed=api.listSavedProjects().find(row=>row.id===entry.id);
    assert.deepEqual(listed.timeSignature,timeSignature);
    assert.equal(listed.bars,4);
    const saved=await api.loadProjectSnapshot(entry.id);
    assert.deepEqual(saved.timeSignature,timeSignature);
    assert.equal(saved.bars,4);
    assert.equal(saved.lengthTicks,lengthTicks);
    const exported=decodeMidi(encodeMidi(saved.notes,saved.bpm,saved.lengthTicks,saved.sections,saved.timeSignature));
    assert.deepEqual(exported.timeSignature,timeSignature);
    assert.equal(exported.lengthTicks,lengthTicks);
    assert.deepEqual(await api.originalMidiFile(entry.id).bytes(),Buffer.from(original));
  }
  await assert.rejects(api.saveProjectSnapshot({name:'Ошибка',project:{...project,timeSignature:{numerator:1,denominator:5},lengthTicks:384*1024+1}}));
  assert.equal(api.listSavedProjects().length,2);
});

test('same titles create independent snapshots, original bytes survive, and listing reads only metadata',async t=>{
  const {api,io}=storage(t);
  assert.deepEqual(api.listSavedProjects(),[]);
  const original=encodeMidi(project.notes,project.bpm,project.lengthTicks);
  const bytes=Buffer.from(original);
  const pending=api.saveProjectSnapshot({name:' Этюд 4/4 ',project,originalBytes:bytes,originalName:'exports/этюд.midi'});
  bytes.fill(0);
  const second=api.saveProjectSnapshot({name:'Этюд 4/4',project:{...project,bpm:139}});
  const [a,b]=await Promise.all([pending,second]);
  assert.notEqual(a.id,b.id);
  assert.equal(a.originalName,'этюд.midi');
  assert.equal(a.name,'Этюд 4/4');
  assert.ok(Number.isSafeInteger(a.savedAt));
  assert.deepEqual(api.listSavedProjects().map(row=>row.id),[b.id,a.id]);
  assert.deepEqual(io.reads,['metadata.json','metadata.json']);
  assert.deepEqual(await api.loadProjectSnapshot(a.id),project);
  assert.equal((await api.loadProjectSnapshot(b.id)).bpm,139);
  assert.deepEqual(await api.originalMidiFile(a.id).bytes(),Buffer.from(original));
  assert.equal(api.originalMidiFile(b.id),null);
});

test('an interrupted snapshot is never listed and a failed write leaves a previous snapshot intact',async t=>{
  const {api,io,document}=storage(t);
  const old=await api.saveProjectSnapshot({name:'Первая',project});
  let release,entered;
  const waiting=new Promise(resolve=>{entered=resolve;});
  io.beforeWrite=async file=>{
    if (file.name==='metadata.json') {
      entered(); await new Promise(resolve=>{release=resolve;});
      throw Error('disk full');
    }
  };
  const saving=api.saveProjectSnapshot({name:'Вторая',project,originalBytes:Uint8Array.of(1,2)});
  await waiting;
  assert.deepEqual(api.listSavedProjects().map(p=>p.id),[old.id]);
  release();
  await assert.rejects(saving,/disk full/);
  assert.deepEqual(fs.readdirSync(path.join(document,'struny-library-v1')),[old.id]);
  assert.deepEqual(await api.loadProjectSnapshot(old.id),project);
});

test('identifiers cannot escape the library, damaged entries are isolated, and Android 7 uses a native move',async t=>{
  const {api,io,document}=storage(t,25);
  await assert.rejects(api.saveProjectSnapshot({name:' '.repeat(9),project}));
  await assert.rejects(api.saveProjectSnapshot({name:'я'.repeat(81),project}));
  await assert.rejects(api.saveProjectSnapshot({name:'Ноты',project:{...project,lengthTicks:32}}));
  await assert.rejects(api.loadProjectSnapshot('../secret'));
  assert.throws(()=>api.originalMidiFile('../../outside'));
  const a=await api.saveProjectSnapshot({name:'../Этюд',project});
  const b=await api.saveProjectSnapshot({name:'Другая',project});
  assert.equal(io.legacyMoves,2);
  const root=path.join(document,'struny-library-v1');
  fs.writeFileSync(path.join(root,a.id,'metadata.json'),'{');
  assert.deepEqual(api.listSavedProjects().map(entry=>entry.id),[b.id]);
  fs.writeFileSync(path.join(root,b.id,'project.json'),'{');
  await assert.rejects(api.loadProjectSnapshot(b.id),/прочитать/);
  assert.equal(fs.existsSync(path.join(document,'Этюд')),false);
});
