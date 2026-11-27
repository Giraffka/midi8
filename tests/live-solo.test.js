const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const babel=require('@babel/core');
const synth=require('../mobile/synth');
const transformed=babel.transformFileSync(path.resolve(__dirname,'../mobile/playback.js'),{
  babelrc:false,configFile:false,plugins:['@babel/plugin-transform-modules-commonjs']
}).code;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const notes=[
  {part:'bass',pitch:40,start:0,duration:1920,velocity:104},
  {part:'keys',pitch:67,start:0,duration:1920,velocity:76}
];

function device(hot) {
  const files=new Map(),players=[];
  class File {
    constructor(root,name) {this.uri=root+'/'+name;}
    create(){files.set(this.uri,[]);}
    get exists(){return files.has(this.uri);}
    delete(){files.delete(this.uri);}
    open(){return {close(){},writeBytes:async bytes=>{files.get(this.uri).push(Buffer.from(bytes));}};}
  }
  function createAudioPlaylist({sources}) {
    const player={sources:sources.slice(),isLoaded:false,playing:false,currentIndex:0,currentTime:0,released:false,
      get currentStatus(){return {currentIndex:this.currentIndex,currentTime:this.currentTime,playing:this.playing};},
      add(source){this.sources.push(source);},
      addListener(_,handler){this.status=handler;return {remove:()=>{this.status=null;}};},
      play(){this.playing=true;if(this.muted)this.currentTime+=.001;},pause(){this.playing=false;},
      destroy(){this.unregistered=true;},
      release(){assert.ok(this.unregistered);this.released=true;this.playing=false;},
      skipTo(i){this.currentIndex=i;this.currentTime=0;},
      async seekTo(seconds){this.currentTime=seconds;},
      ready(){this.isLoaded=true;this.status?.(this.currentStatus);},
      update(seconds){this.currentTime=seconds;this.status?.(this.currentStatus);}
    };
    players.push(player);
    return player;
  }
  const api={};
  const imports={'expo-audio':{createAudioPlaylist,setAudioModeAsync:async()=>{}},
    'expo-file-system':{File,FileMode:{WriteOnly:0},Paths:{cache:'cache'}},'./synth':synth};
  new Function('require','exports','module',transformed)(id=>imports[id],api,{hot});
  return {api,players,files};
}

test('live solo preloads while the mix plays; handoff follows the native clock, then restores the mix',async()=>{
  const {api,players,files}=device(),progress=[];
  await api.playArrangement(notes,120,{lengthTicks:1920,onProgress:v=>progress.push(v)});
  const mix=players[0];mix.ready();mix.update(.3);
  api.setPlaybackPart('keys');await flush();
  const solo=players[1];assert.ok(mix.playing);assert.ok(!solo.playing);
  mix.update(.48);solo.ready();await flush();
  assert.ok(mix.released && solo.playing);assert.ok(Math.abs(solo.currentTime-.18)<.002);
  assert.equal(progress.at(-1),461);
  const target=synth.prepareWave(notes.filter(n=>n.part==='keys'),120,1920,288);
  const firstBlock=Buffer.from(target.pcmBlocks().next().value);
  assert.deepEqual(files.get(solo.sources[0].uri)[1],firstBlock);
  const fullStart=Math.round(288+solo.currentTime*960);
  api.setPlaybackPart(null);await flush();const full=players[2];full.ready();await flush();
  assert.ok(solo.released && full.playing);
  assert.deepEqual(files.get(full.sources[0].uri)[1],Buffer.from(synth.prepareWave(notes,120,1920,fullStart).pcmBlocks().next().value));
  assert.ok(progress.every((v,i)=>!i || progress[i-1]<=v));
  api.stopPlayback();assert.equal(files.size,0);
});

test('paused solo preserves its position; an empty instrument plays silence until the true ending',async()=>{
  const {api,players,files}=device(),progress=[];let ends=0;
  await api.playArrangement(notes,120,{lengthTicks:1920,startTick:480,onProgress:v=>progress.push(v),onEnd:()=>ends++});
  players[0].ready();players[0].update(.1);api.pausePlayback();
  api.setPlaybackPart('violin');await flush();const silent=players[1];silent.ready();await flush();
  assert.equal(progress.at(-1),576);assert.ok(!silent.playing);assert.equal(ends,0);
  assert.ok(files.get(silent.sources[0].uri)[1].every(v=>v===0));
  api.resumePlayback();assert.ok(silent.playing);silent.update(.2);assert.ok(progress.at(-1)>576);
  silent.status({didJustFinish:true,currentIndex:silent.sources.length-1,trackCount:silent.sources.length});
  assert.equal(ends,1);assert.equal(progress.at(-1),1920);assert.ok(silent.released);
});

test('a quick off cancels an in-flight switch; seek and stop release unfinished mixes',async()=>{
  const {api,players,files}=device();
  await api.playArrangement(notes,120,{lengthTicks:1920});const first=players[0];first.ready();first.update(.12);
  api.setPlaybackPart('bass');await flush();const stale=players[1];first.update(.24);
  let finishSeek;
  stale.seekTo=()=>new Promise(resolve=>{finishSeek=resolve;});
  stale.ready();assert.ok(first.playing && !first.released);
  api.setPlaybackPart(null);assert.ok(first.playing && stale.released);
  finishSeek();await flush();assert.ok(first.playing);
  api.setPlaybackPart('keys');await flush();const abandoned=players[2];
  await api.playArrangement(notes,120,{lengthTicks:1920,startTick:960,soloPart:'keys'});
  assert.ok(abandoned.released && first.released && players[3].playing);
  api.setPlaybackPart(null);api.stopPlayback();await flush();
  assert.ok(players.every(p=>p.released));assert.equal(files.size,0);
});

test('resume during solo preparation waits for the selected mix and preserves the inferred track length',async()=>{
  const {api,players,files}=device();
  await api.playArrangement(notes,120);
  const original=players[0];original.ready();original.update(.25);api.pausePlayback();
  api.setPlaybackPart('drums');api.resumePlayback();assert.ok(!original.playing);
  await flush();const silent=players[1];silent.ready();await flush();
  assert.ok(silent.playing && original.released);
  assert.ok(files.get(silent.sources[0].uri)[1].every(v=>v===0));
  api.stopPlayback();
});

test('live mute silences every selected part and preserves the native clock through the project ending',async()=>{
  const {api,players,files}=device(),progress=[];
  let ends=0;
  const parts=[...notes,{part:'violin',pitch:72,start:2100,duration:300,velocity:88}];
  await api.playArrangement(parts,120,{mutedParts:['keys','violin'],onProgress:v=>progress.push(v),onEnd:()=>ends++});
  const bass=players[0];bass.ready();
  const audible=notes.filter(n=>n.part==='bass');
  assert.deepEqual(files.get(bass.sources[0].uri)[1],Buffer.from(synth.prepareWave(audible,120,2400).pcmBlocks().next().value));
  bass.update(.2);
  api.setPlaybackMuted(['violin','keys','keys']);await flush();
  assert.equal(players.length,1);
  api.setPlaybackMuted(['keys','bass','violin','drums']);await flush();
  const silent=players[1];
  bass.update(.3);silent.ready();await flush();
  assert.ok(bass.released && silent.playing);
  assert.equal(progress.at(-1),288);
  for (const {uri} of silent.sources) for (const pcm of files.get(uri).slice(1)) assert.ok(pcm.every(byte=>byte===0));
  silent.update(.35);
  assert.ok(progress.at(-1)>288);
  silent.status({didJustFinish:true,currentIndex:silent.sources.length-1,trackCount:silent.sources.length});
  assert.equal(ends,1);assert.equal(progress.at(-1),2400);assert.equal(files.size,0);
});

test('solo auditions a muted instrument, remembers mute edits, and restores the new mix while paused',async()=>{
  const {api,players,files}=device(),progress=[];
  const muted=['keys','bass'];
  await api.playArrangement(notes,120,{mutedParts:muted,lengthTicks:1920,startTick:480,onProgress:t=>progress.push(t)});
  const silent=players[0];silent.ready();silent.update(.125);api.pausePlayback();
  assert.equal(progress.at(-1),600);
  muted.length=0; // An external array mutation cannot change the session's mix.
  api.setPlaybackPart('keys');
  api.setPlaybackMuted(['keys','violin']);await flush();
  const keys=players[1];keys.ready();await flush();
  assert.ok(!keys.playing && silent.released);
  const reference=part=>Buffer.from(synth.prepareWave(notes.filter(n=>n.part===part),120,1920,600).pcmBlocks().next().value);
  assert.deepEqual(files.get(keys.sources[0].uri)[1],reference('keys'));
  api.setPlaybackMuted(['keys']);await flush();assert.equal(players.length,2);
  api.setPlaybackPart(null);await flush();const bass=players[2];bass.ready();await flush();
  assert.ok(!bass.playing && keys.released);
  assert.deepEqual(files.get(bass.sources[0].uri)[1],reference('bass'));
  assert.equal(progress.at(-1),600);api.resumePlayback();assert.ok(bass.playing);
  api.stopPlayback();assert.equal(files.size,0);
});

test('rapidly changing solo and mute keeps the latest command; a failed handoff reports the audible settings',async()=>{
  const {api,players,files}=device(),errors=[];
  await api.playArrangement(notes,120,{lengthTicks:1920,mutedParts:['keys'],onMixError:(...args)=>errors.push(args)});
  const first=players[0];first.ready();first.update(.1);
  api.setPlaybackMuted([]);await flush();const abandoned=players[1];
  const staleStatus=abandoned.status;
  api.setPlaybackPart('keys');await flush();const solo=players[2];
  assert.ok(abandoned.released);
  api.setPlaybackMuted(['bass']);solo.ready();await flush();
  assert.ok(first.released && solo.playing);
  staleStatus({error:{message:'stale'}});
  assert.deepEqual(errors,[]);
  api.setPlaybackPart(null);await flush();const failed=players[3];
  failed.status({error:{message:'test audio failure'}});
  assert.ok(failed.released && solo.playing);
  assert.equal(errors.length,1);
  const [error,activeSolo,activeMutes]=errors[0];
  assert.equal(error.message,'test audio failure');assert.equal(activeSolo,'keys');assert.deepEqual(activeMutes,['bass']);
  activeMutes.length=0;
  const recoveredStart=Math.round(96+solo.currentTime*960);
  api.setPlaybackPart(null);await flush();const recovered=players[4];recovered.ready();await flush();
  const expected=synth.prepareWave(notes.filter(n=>n.part==='keys'),120,1920,recoveredStart);
  assert.deepEqual(files.get(recovered.sources[0].uri)[1],Buffer.from(expected.pcmBlocks().next().value));
  api.stopPlayback();assert.equal(files.size,0);
});

test('two tracks to one late in a three-minute song waits for an advancing replacement before cutting the old audio',async t=>{
  const {api,players,files}=device(),progress=[],errors=[];
  t.after(()=>api.stopPlayback());
  const end=180*960,start=163*960;
  const score=notes.map(n=>({...n,start,duration:end-start}));
  await api.playArrangement(score,120,{lengthTicks:end,startTick:start,mutedParts:['violin','drums'],
    onProgress:value=>progress.push(value),onMixError:error=>errors.push(error)});
  const old=players[0];old.ready();old.update(.1);
  api.setPlaybackMuted(['keys','violin','drums']);await flush();
  const single=players[1];
  single.play=()=>{}; // Native playWithAudioFocus may silently delay or decline a start.
  old.update(.28);single.ready();await flush();
  assert.ok(old.playing && !old.released && single.muted && !single.playing);
  old.update(.48);
  single.status({...single.currentStatus,playing:true,isBuffering:true});
  assert.equal(progress.at(-1),start+461);
  assert.ok(old.playing && !old.released);
  single.playing=true;
  single.status(single.currentStatus); // isPlaying without clock movement is still insufficient.
  assert.ok(!old.released);
  single.update(.38);await flush();
  assert.ok(old.released && single.playing && !single.muted);
  single.update(.54);assert.ok(progress.at(-1)>start+461);
  const reference=synth.prepareWave(score.filter(n=>n.part==='bass'),120,end,start+96);
  assert.ok(files.get(single.sources[0].uri)[1].equals(Buffer.from(reference.pcmBlocks().next().value)));
  assert.deepEqual(errors,[]);
});

test('a refused replacement rolls back to the audible two-track mix, even without further native events',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:123456});
  const {api,players}=device(),errors=[],pauses=[];
  t.after(()=>api.stopPlayback());
  await api.playArrangement(notes,120,{lengthTicks:1920,mutedParts:['drums','violin'],
    onMixError:(...args)=>errors.push(args),onPause:()=>pauses.push(true)});
  const old=players[0];old.ready();old.update(.1);
  api.setPlaybackMuted(['keys','drums','violin']);await flush();
  const single=players[1];single.play=()=>{};single.ready();
  old.update(.3);
  t.mock.timers.tick(7100);await flush();
  assert.ok(old.playing && !old.released && single.released);
  assert.equal(errors.length,1);assert.deepEqual(errors[0].slice(1),[null,['drums','violin']]);
  assert.deepEqual(pauses,[]);
});

test('native focus loss produces an actual paused state and preserves the seek position for resume',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:1000});
  const {api,players}=device(),progress=[];let pauses=0;
  t.after(()=>api.stopPlayback());
  await api.playArrangement(notes,120,{lengthTicks:1920,startTick:480,mutedParts:['keys'],
    onProgress:x=>progress.push(x),onPause:()=>pauses++});
  const player=players[0];player.ready();player.update(.2);
  player.playing=false; // Expo stops sending its periodic Android events at this point.
  t.mock.timers.tick(950);
  assert.equal(pauses,1);assert.equal(progress.at(-1),672);
  assert.ok(!player.playing && !player.released && api.resumePlayback() && player.playing);
  player.update(.4);assert.equal(progress.at(-1),864);
  api.pausePlayback();t.mock.timers.tick(9000);assert.equal(pauses,1);
});

test('a native queue-end event delivered after more WAVs were added advances to the prepared next item',async t=>{
  const {api,players}=device(),progress=[];let ends=0;
  t.after(()=>api.stopPlayback());
  await api.playArrangement(notes,120,{lengthTicks:12000,onProgress:v=>progress.push(v),onEnd:()=>ends++});
  const player=players[0];player.ready();assert.ok(player.sources.length>2);
  player.playing=false;
  player.status({...player.currentStatus,didJustFinish:true,trackCount:player.sources.length});
  assert.equal(player.currentIndex,1);assert.ok(player.playing && !player.released);
  player.update(.2);
  assert.ok(progress.at(-1)>1500);assert.equal(ends,0);
  player.status({currentIndex:0,didJustFinish:true,trackCount:1});
  assert.equal(player.currentIndex,1);assert.equal(ends,0);
});

test('Metro replacement reports the last native position and disposes both the old and pending mix',async()=>{
  let dispose,paused=0;
  const progress=[];
  const {api,players,files}=device({dispose(fn){dispose=fn;}});
  await api.playArrangement(notes,120,{lengthTicks:1920,onProgress:v=>progress.push(v),onPause:()=>paused++});
  const original=players[0];original.ready();original.update(.2);
  api.setPlaybackMuted(['keys']);await flush();
  original.currentTime=.29;dispose();
  assert.equal(progress.at(-1),278);
  assert.equal(paused,1);assert.ok(players.every(p=>p.unregistered && p.released));
  assert.equal(api.resumePlayback(),false);assert.equal(files.size,0);
  players[1].ready();await flush();assert.equal(paused,1);
});
