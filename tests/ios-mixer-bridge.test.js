const test=require('node:test');
const assert=require('node:assert/strict');
const babel=require('@babel/core');
const synth=require('../mobile/synth');
const base64=require('base64-js');

const score=[
  {part:'bass',pitch:43,start:0,duration:2700,velocity:94},
  {part:'keys',pitch:64,start:280,duration:900,velocity:82}
];
const compiled=babel.transformFileSync(require.resolve('../mobile/iosMixerBridge.js'),{
  babelrc:false,configFile:false,plugins:['@babel/plugin-transform-modules-commonjs']
}).code;

function device(t,onRead,hot){
  const api={},commands=[],prepared=[],read=[];
  const prepareWave=(notes,...args)=>{
    prepared.push(notes[0]?.part);
    const wave=synth.prepareWave(notes,...args);
    return {...wave,pcmBlocks:function*(){
      for (const block of wave.pcmBlocks()) {
        read.push(notes[0]?.part);onRead?.(api,read.length);
        yield block;
      }
    }};
  };
  const modules={'expo-audio':{setAudioModeAsync:async()=>{}},'./synth':{...synth,prepareWave},'base64-js':base64};
  new Function('exports','require','module',compiled)(api,id=>modules[id],{hot});
  t.after(()=>api.stopPlayback());
  const attach=()=>api.attachIosMixer(c=>commands.push(c));
  const event=(type,sessionId,fields={})=>api.handleIosMixerMessage({type,sessionId,...fields});
  const chunk=async(sessionId,startFrame)=>{
    event('need',sessionId,{startFrame});
    const limit=Date.now()+2000;
    let next;
    while (!(next=commands.find(c=>c.type==='chunk' && c.sessionId===sessionId && c.startFrame===startFrame))) {
      if (Date.now()>limit) assert.fail('PCM request timed out');
      await new Promise(done=>setTimeout(done,2));
    }
    return next;
  };
  return {api,attach,event,chunk,commands,prepared,read};
}

test('mix toggles before host readiness enter the initial graph; all later taps send the latest gains synchronously',async t=>{
  const {api,attach,event,commands,prepared,read}=device(t);
  await api.playArrangement(score,120,{lengthTicks:3000});
  api.setPlaybackMuted(['bass','bass']);api.setPlaybackPart('keys');api.pausePlayback();
  attach();assert.equal(commands.length,0);
  event('ready');const first=commands[0];
  assert.equal(first.type,'start');assert.deepEqual(first.parts,['bass','keys']);
  assert.equal(first.soloPart,'keys');assert.deepEqual(first.mutedParts,['bass']);
  assert.equal(first.mixRevision,2);
  assert.deepEqual(commands.map(c=>c.type),['start','pause']);
  event('ready');api.setPlaybackPart(null);api.setPlaybackMuted([]);api.setPlaybackMuted(['keys']);
  assert.deepEqual(commands.map(c=>c.type),['start','pause','mix','mix','mix']);
  assert.deepEqual(commands.filter(c=>c.type==='mix').map(c=>c.mixRevision),[3,4,5]);
  assert.deepEqual(commands.at(-1),{type:'mix',sessionId:first.sessionId,soloPart:null,mutedParts:['keys'],mixRevision:5});
  assert.deepEqual(prepared,['bass','keys']);assert.equal(read.length,0);
});

test('one requested block per instrument, exact PCM, final short block, absolute MIDI tick after seek and one ending',async t=>{
  const {api,attach,event,chunk,commands,prepared,read}=device(t);
  attach();event('ready');const ticks=[],ends=[];
  await api.playArrangement(score,120,{lengthTicks:2800,startTick:480,mutedParts:['keys'],
    onProgress:v=>ticks.push(v),onEnd:e=>ends.push(e)});
  const {sessionId:id,parts,totalFrames}=commands[0];assert.deepEqual(ticks,[480]);
  const reference=parts.map(part=>synth.prepareWave(score.filter(n=>n.part===part),120,2800,480).pcmBlocks());
  for(let start=0;start<totalFrames;start+=synth.BLOCK){
    event('need',id,{startFrame:start+1});event('need','old-session',{startFrame:start});
    const pending=chunk(id,start);
    event('need',id,{startFrame:start}); // duplicate, including while the first request is rendering
    const received=await pending;
    assert.equal(received.frames,Math.min(synth.BLOCK,totalFrames-start));
    parts.forEach((part,i)=>assert.deepEqual(Buffer.from(received.pcm[part],'base64'),Buffer.from(reference[i].next().value)));
    event('need',id,{startFrame:start}); // old block after the accepted delivery
  }
  assert.deepEqual(prepared,parts);assert.equal(read.length,2*Math.ceil(totalFrames/synth.BLOCK));
  assert.equal(commands.filter(c=>c.type==='chunk').length,Math.ceil(totalFrames/synth.BLOCK));
  event('progress',id,{frame:22050});event('progress',id,{frame:5000});
  assert.deepEqual(ticks,[480,1440]);
  event('ended',id,{frame:totalFrames});event('ended',id,{frame:totalFrames});
  assert.deepEqual(ticks,[480,1440,2800]);assert.deepEqual(ends,[undefined]);assert.equal(api.pausePlayback(),false);
});

test('a new seek during rendering cancels old block output and stale page events',async t=>{
  let replacement;
  const {api,attach,event,chunk,commands,read}=device(t,(bridge,n)=>{
    if(n===1) replacement=bridge.playArrangement(score,120,{lengthTicks:2800,startTick:1900,mutedParts:['bass']});
  });
  attach();event('ready');let oldEnds=0;
  await api.playArrangement(score,120,{lengthTicks:2800,onEnd:()=>oldEnds++});
  const old=commands[0].sessionId;
  event('need',old,{startFrame:0});
  while (!replacement) await new Promise(done=>setTimeout(done,1));
  await replacement;
  const id=commands.filter(c=>c.type==='start').at(-1).sessionId;
  assert.notEqual(id,old);event('error',old,{message:'stale'});event('ended',old,{frame:10});
  event('need',old,{startFrame:synth.BLOCK});
  const received=await chunk(id,0);
  assert.deepEqual(read,['bass','bass','keys']);assert.equal(oldEnds,0);
  assert.equal(commands.some(c=>c.type==='chunk'&&c.sessionId===old),false);
  assert.deepEqual(Buffer.from(received.pcm.bass,'base64'),
    Buffer.from(synth.prepareWave([score[0]],120,2800,1900).pcmBlocks().next().value));
  api.stopPlayback();event('need',id,{startFrame:synth.BLOCK});
  assert.equal(commands.at(-1).type,'stop');assert.equal(api.resumePlayback(),false);
});

test('explicit pauses, unplanned interruptions, detached hosts and failure only affect the active transport',async t=>{
  const {api,attach,event,commands}=device(t);const paused=[],ends=[],progress=[];
  const detach=attach();event('ready');
  await api.playArrangement(score,120,{lengthTicks:3000,onPause:()=>paused.push(1),onEnd:e=>ends.push(e),onProgress:x=>progress.push(x)});
  const id=commands[0].sessionId;
  assert.ok(api.pausePlayback());assert.ok(api.resumePlayback());
  event('paused',id,{frame:10,interrupted:false});assert.deepEqual(paused,[]);
  event('progress',id,{frame:22050});event('paused',id,{frame:23000,interrupted:true});
  const held=progress.at(-1);event('progress',id,{frame:25000});assert.equal(progress.at(-1),held);
  assert.deepEqual(paused,[1]);api.resumePlayback();
  const detachSecond=attach();assert.equal(ends.length,1);assert.match(ends[0].message,/микшер/);
  detach();event('ready');
  await api.playArrangement(score,120,{lengthTicks:1000,onEnd:e=>ends.push(e)});
  const next=commands.at(-1).sessionId;event('error',id,{message:'old'});assert.equal(ends.length,1);
  event('error',next,{message:'audio error'});assert.equal(ends[1].message,'audio error');
  detachSecond();assert.equal(api.pausePlayback(),false);
});

test('an empty track selection keeps a silent timeline, and seeking to the exact end completes locally',async t=>{
  const {api,attach,event,chunk,commands,read}=device(t);
  attach();event('ready');const ends=[];
  await api.playArrangement([],120,{lengthTicks:128,soloPart:'violin',onEnd:e=>ends.push(e)});
  const start=commands[0];assert.deepEqual(start.parts,[]);
  const silent=await chunk(start.sessionId,0);assert.deepEqual(silent.pcm,{});assert.equal(silent.frames,start.totalFrames);
  event('ended',start.sessionId,{frame:start.totalFrames});assert.equal(ends.length,1);assert.deepEqual(read,[]);
  await api.playArrangement(score,120,{lengthTicks:128,startTick:128,onEnd:e=>ends.push(e)});
  assert.equal(ends.length,2);assert.equal(commands.filter(c=>c.type==='start').length,1);
});

test('hot reload stops the WebView output once, pauses the UI and ignores late replies',async t=>{
  let dispose;
  const {api,attach,event,commands}=device(t,null,{dispose(fn){dispose=fn;}});
  attach();event('ready');let pauses=0,ends=0;
  await api.playArrangement(score,120,{lengthTicks:3000,onPause:()=>pauses++,onEnd:()=>ends++});
  const id=commands[0].sessionId;
  api.setPlaybackMuted(['keys']);assert.equal(pauses,0);
  dispose();event('need',id,{startFrame:0});event('ended',id,{frame:100});
  assert.equal(pauses,1);assert.equal(ends,0);assert.equal(api.resumePlayback(),false);
  assert.deepEqual(commands.map(c=>c.type),['start','mix','stop']);
  const fresh=device(t);fresh.attach();fresh.event('ready');
  await fresh.api.playArrangement(score,120,{lengthTicks:3000});
  assert.notEqual(fresh.commands[0].sessionId,id);fresh.event('ended',id,{frame:100});
  assert.ok(fresh.api.pausePlayback());
});
