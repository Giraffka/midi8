const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const babel=require('@babel/core');
const synth=require('../mobile/synth');
const transformed=babel.transformFileSync(path.resolve(__dirname,'../mobile/playback.js'),{
  babelrc:false,configFile:false,plugins:['@babel/plugin-transform-modules-commonjs']
}).code;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const score=[
  {part:'bass',pitch:40,start:0,duration:1920,velocity:104},
  {part:'keys',pitch:67,start:0,duration:1920,velocity:76}
];

function device(t,{hot,write,os='android'}={}) {
  const files=new Map(),players=[];
  class File {
    constructor(root,name){this.uri=root+'/'+name;}
    create(){files.set(this.uri,[]);}
    get exists(){return files.has(this.uri);}
    delete(){files.delete(this.uri);}
    open(){return {close(){},writeBytes:async bytes=>{
      await write?.(this.uri);
      files.get(this.uri).push(Buffer.from(bytes));
    }};}
  }
  function createAudioPlaylist({sources}) {
    const player={sources:sources.slice(),isLoaded:false,isBuffering:false,playing:false,
      currentIndex:0,currentTime:0,volume:1,muted:false,playbackRate:1,seeks:0,released:false,
      get trackCount(){return this.sources.length;},
      get currentStatus(){return {currentIndex:this.currentIndex,currentTime:this.currentTime,playing:this.playing,
        isLoaded:this.isLoaded,isBuffering:this.isBuffering,trackCount:this.trackCount};},
      add(source){this.sources.push(source);},
      addListener(_,handler){this.status=handler;return {remove:()=>{this.status=null;}};},
      play(){this.playing=true;},pause(){this.playing=false;},destroy(){this.unregistered=true;},
      release(){assert.ok(this.unregistered);this.released=true;this.playing=false;},
      skipTo(i){this.currentIndex=i;this.currentTime=0;},
      async seekTo(seconds){this.currentTime=seconds;this.seeks++;},
      ready(){this.isLoaded=true;this.status?.(this.currentStatus);},
      update(seconds,i=this.currentIndex){this.currentTime=seconds;this.currentIndex=i;this.status?.(this.currentStatus);}
    };
    players.push(player);return player;
  }
  const api={};
  const imports={'react-native':{Platform:{OS:os}},'expo-audio':{createAudioPlaylist,setAudioModeAsync:async()=>{}},
    'expo-file-system':{File,FileMode:{WriteOnly:0},Paths:{cache:'cache'}},'./synth':synth};
  new Function('require','exports','module',transformed)(id=>imports[id],api,{hot});
  t.after(()=>api.stopPlayback());
  return {api,players,files};
}

test('native playlists reserve headroom for five and six stems while preserving smaller mixes',async t=>{
  const parts=['drums','keys','bass','violin','guitar1','guitar2'];
  const notes=parts.map(part=>({part,pitch:48,start:0,duration:12,velocity:96}));
  for (const [count,gain] of [[1,1],[2,.8],[3,.8],[4,.8],[5,.65],[6,.65]]) {
    const {api,players}=device(t);
    await api.playArrangement(notes.slice(0,count),120,{lengthTicks:24});
    assert.deepEqual(players.map(p=>p.volume),Array(count).fill(gain));
    api.stopPlayback();
  }
});

test('all streams prime together; live solo uses the pre-rendered PCM of the selected track at its current native time',async t=>{
  const {api,players,files}=device(t),progress=[];
  await api.playArrangement(score,120,{lengthTicks:1920,onProgress:v=>progress.push(v)});
  const [bass,keys]=players;
  bass.ready();assert.ok(!bass.playing && !keys.playing);
  keys.ready();assert.ok(bass.playing && keys.playing);
  bass.update(.3);keys.update(.3);
  api.setPlaybackPart('keys');
  assert.equal(bass.volume,0);assert.ok(keys.volume>0);
  assert.ok(bass.playing && keys.playing && !bass.released && !keys.released);
  const target=synth.prepareWave(score.filter(n=>n.part==='keys'),120,1920);
  assert.ok(files.get(keys.sources[0].uri)[1].equals(Buffer.from(target.pcmBlocks().next().value)));
  bass.update(.48);keys.update(.48);assert.equal(progress.at(-1),461);
  api.setPlaybackPart(null);assert.ok(bass.volume>0 && keys.volume>0);
  assert.equal(bass.seeks+keys.seeks,0);
});

test('an empty solo and all muted tracks remain silent through the true ending and the clock still advances',async t=>{
  const {api,players,files}=device(t),progress=[];let ends=0;
  await api.playArrangement(score,120,{startTick:480,onProgress:t=>progress.push(t),onEnd:()=>ends++});
  for (const p of players)p.ready();
  api.setPlaybackPart('violin');assert.ok(players.every(p=>p.volume===0 && p.playing));
  players[0].update(.1);api.pausePlayback();
  assert.equal(progress.at(-1),576);
  api.setPlaybackMuted(['keys','bass']);api.setPlaybackPart(null);api.resumePlayback();
  assert.ok(players.every(p=>p.playing && p.volume===0));
  players[0].update(.3);assert.equal(progress.at(-1),768);
  players[0].status({didJustFinish:true,currentIndex:players[0].trackCount-1});
  assert.equal(ends,1);assert.equal(progress.at(-1),1920);
  assert.ok(players.every(p=>p.released));assert.equal(files.size,0);
});

test('a muted solo can be auditioned and changing the mute list while paused applies on leaving solo',async t=>{
  const {api,players}=device(t);
  await api.playArrangement(score,120,{mutedParts:['keys'],lengthTicks:1920,soloPart:'keys'});
  const [bass,keys]=players;
  for (const p of players)p.ready();
  assert.equal(bass.volume,0);assert.ok(keys.volume>0);
  api.pausePlayback();api.setPlaybackMuted(['bass']);
  api.setPlaybackPart('bass');assert.ok(bass.volume>0 && keys.volume===0);
  api.setPlaybackPart(null);assert.ok(bass.volume===0 && keys.volume>0);
  assert.ok(players.every(p=>!p.playing));
  api.resumePlayback();assert.ok(players.every(p=>p.playing));
});

test('seek during a slow write cancels stale PCM and stop releases all native audio and temporary files',async t=>{
  let releaseWrite;
  const firstWrite=new Promise(resolve=>{releaseWrite=resolve;});
  let block=true;
  const {api,players,files}=device(t,{write:async()=>{if(block)await firstWrite;}});
  const stale=api.playArrangement(score,120,{lengthTicks:1920});await flush();
  api.setPlaybackPart('bass');api.pausePlayback();api.resumePlayback();
  block=false;
  const live=api.playArrangement(score,120,{lengthTicks:1920,startTick:960,mutedParts:['keys']});
  releaseWrite();await Promise.all([stale,live]);
  assert.equal(players.length,2);
  const bass=players[0];
  const expected=synth.prepareWave([score[0]],120,1920,960);
  assert.ok(files.get(bass.sources[0].uri)[1].equals(Buffer.from(expected.pcmBlocks().next().value)));
  for (const p of players)p.ready();
  const oldStatus=bass.status;api.stopPlayback();
  oldStatus({error:{message:'late'}});
  assert.ok(players.every(p=>p.released));assert.equal(files.size,0);
});

test('a late queue-end notification restarts the next available WAV while a true project ending fires once',async t=>{
  const {api,players}=device(t);let ends=0;
  await api.playArrangement(score,120,{lengthTicks:11000,onEnd:()=>ends++});
  for (const p of players)p.ready();
  const oldStatus=players[0].status;
  for (const p of players) {
    p.playing=false;p.status({...p.currentStatus,didJustFinish:true,trackCount:p.sources.length});
    assert.equal(p.currentIndex,1);assert.ok(p.playing);
    p.status({currentIndex:0,didJustFinish:true});
    assert.equal(p.currentIndex,1);
  }
  await flush();assert.equal(ends,0);
  players[0].update(0,2);await flush();
  players[0].status({currentIndex:players[0].sources.length-1,didJustFinish:true});
  oldStatus({currentIndex:0,didJustFinish:true});assert.equal(ends,1);
});

test('unexpected native focus loss pauses the UI at the real position instead of leaving a false playing state',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:30000});
  const {api,players}=device(t),progress=[];let pauses=0;
  await api.playArrangement(score,120,{lengthTicks:1920,startTick:480,mutedParts:['keys'],
    onProgress:v=>progress.push(v),onPause:()=>pauses++});
  for (const p of players){p.ready();p.update(.2);p.playing=false;}
  players.forEach(p=>{p.playing=false;});
  t.mock.timers.tick(1200);
  assert.equal(pauses,1);assert.equal(progress.at(-1),672);
  assert.ok(api.resumePlayback() && players.every(p=>p.playing));
  api.pausePlayback();t.mock.timers.tick(10000);assert.equal(pauses,1);
});

test('the shared clock gently corrects small drift and realigns a late instrument without pausing the master',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:40000});
  const {api,players}=device(t);
  await api.playArrangement(score,120,{lengthTicks:4000});
  const [clock,late]=players;
  for (const p of players)p.ready();
  clock.update(.4);late.update(.34);
  t.mock.timers.tick(400);assert.ok(late.playbackRate>1);
  clock.update(.54);late.update(.535);
  t.mock.timers.tick(200);assert.equal(late.playbackRate,1);
  clock.update(.69);late.update(.1);
  t.mock.timers.tick(200);await flush();
  assert.equal(late.seeks,1);assert.ok(late.volume===0 && clock.playing);
  clock.update(.07,1);late.update(.07,1);
  t.mock.timers.tick(200);assert.ok(late.volume>0 && clock.playing && late.playing);
});

test('only a few WAVs per instrument are written ahead, and old cached fragments are removed as playback advances',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:60000});
  const {api,players,files}=device(t);
  await api.playArrangement(score,120,{lengthTicks:180*960});
  assert.equal(players.length,2);
  const firstUri=players[0].sources[0].uri;
  for (const p of players){assert.equal(p.sources.length,4);p.ready();}
  assert.equal(files.size,8);
  players[1].update(.01,3);players[0].update(.01,3);await flush();
  assert.equal(players[0].sources.length,7);
  assert.ok(!files.has(firstUri));assert.ok(files.size<=12);
});

test('Metro replacement retains the latest native position and disposes every warmed stem',async t=>{
  let dispose,paused=0;
  const {api,players,files}=device(t,{hot:{dispose(fn){dispose=fn;}}}),progress=[];
  await api.playArrangement(score,120,{lengthTicks:1920,onProgress:v=>progress.push(v),onPause:()=>paused++});
  for (const p of players)p.ready();
  players[0].currentTime=.29;dispose();
  assert.equal(progress.at(-1),278);
  assert.equal(paused,1);assert.ok(players.every(p=>p.unregistered && p.released));
  assert.equal(api.resumePlayback(),false);assert.equal(files.size,0);
});

test('pause and resume near the end do not require a naturally finished follower to load or play again',async t=>{
  const {api,players}=device(t);let ends=0;
  await api.playArrangement(score,120,{lengthTicks:1920,onEnd:()=>ends++});
  const [master,early]=players;master.ready();early.ready();
  early.update(.5,1);early.playing=false;early.isLoaded=false;
  early.status({...early.currentStatus,didJustFinish:true});
  assert.equal(ends,0);
  api.pausePlayback();api.resumePlayback();
  assert.ok(master.playing && !early.playing);
  master.status({currentIndex:1,didJustFinish:true});assert.equal(ends,1);
});

test('after a system interruption Expo cannot restart stems behind a UI that already reported pause',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:41000});
  const {api,players}=device(t);let pauses=0;
  await api.playArrangement(score,120,{lengthTicks:1920,onPause:()=>pauses++});
  players.forEach(p=>p.ready());
  players.forEach(p=>{p.update(.15);p.playing=false;});
  t.mock.timers.tick(1200);assert.equal(pauses,1);
  for (const p of players) {
    p.play();p.status(p.currentStatus);
    assert.equal(p.playing,false);
  }
  assert.equal(pauses,1);assert.ok(api.resumePlayback() && players.every(p=>p.playing));
});

test('iOS AVQueuePlayer keeps live mute and solo independent of Expo restoring pre-interruption volumes',async t=>{
  const {api,players}=device(t,{os:'ios'});
  await api.playArrangement(score,120,{lengthTicks:1920,mutedParts:['keys']});
  const [bass,keys]=players;
  players.forEach(p=>p.ready());
  const audible=()=>players.filter(p=>p.playing && !p.muted && p.volume>0);
  assert.deepEqual(audible(),[bass]);
  const volumes=players.map(p=>p.volume);
  players.forEach(p=>{p.volume*=.5;});
  api.setPlaybackMuted(['bass']);
  players.forEach((p,i)=>{p.volume=volumes[i];}); // AudioModule.resumeInterruptedPlayers in duckOthers mode.
  assert.deepEqual(audible(),[keys]);
  api.setPlaybackPart('bass');assert.deepEqual(audible(),[bass]);
  api.setPlaybackPart(null);assert.deepEqual(audible(),[keys]);
  api.setPlaybackMuted([]);assert.deepEqual(audible(),[bass,keys]);
  assert.equal(players.length,2);assert.ok(players.every(p=>p.seeks===0));
});
