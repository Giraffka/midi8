const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const babel=require('@babel/core');
const synth=require('../mobile/synth');

const playback=babel.transformFileSync(path.resolve(__dirname,'../mobile/playback.js'),{
  babelrc:false,configFile:false,plugins:['@babel/plugin-transform-modules-commonjs']
}).code;

function instrumentDevice() {
  const work=[],players=[],files=new Set();
  class File {
    constructor(root,name){this.uri=root+'/'+name;}
    create(){work.push('file.create');files.add(this.uri);}
    get exists(){return files.has(this.uri);}
    delete(){work.push('file.delete');files.delete(this.uri);}
    open(){return {writeBytes:async()=>{work.push('file.write');},close(){}};}
  }
  function createAudioPlaylist({sources}) {
    work.push('playlist.create');
    const player={
      sources:[...sources],isLoaded:true,isBuffering:false,playing:false,currentIndex:0,currentTime:0,volume:1,
      get currentStatus(){return {currentIndex:this.currentIndex,currentTime:this.currentTime,trackCount:this.sources.length,
        playing:this.playing,isBuffering:false,isLoaded:true};},
      add(source){work.push('playlist.add');this.sources.push(source);},
      addListener(_,onStatus){this.report=()=>onStatus(this.currentStatus);return {remove(){}};},
      play(){work.push('transport.play');this.playing=true;},
      pause(){work.push('transport.pause');this.playing=false;},
      async seekTo(seconds){work.push('transport.seek');this.currentTime=seconds;},
      skipTo(index){work.push('transport.skip');this.currentIndex=index;this.currentTime=0;},
      destroy(){work.push('playlist.destroy');},release(){work.push('playlist.release');}
    };
    players.push(player);
    return player;
  }
  const imports={
    'react-native':{Platform:{OS:'android'}},
    'expo-audio':{createAudioPlaylist,setAudioModeAsync:async()=>work.push('audio.mode')},
    'expo-file-system':{File,FileMode:{WriteOnly:0},Paths:{cache:'test-cache'}},
    './synth':{...synth,prepareWave(...args){
      work.push('pcm.prepare');
      const wave=synth.prepareWave(...args);
      return {...wave,*pcmBlocks(){for (const block of wave.pcmBlocks()) {work.push('pcm.render');yield block;}}};
    }}
  };
  const api={};
  new Function('require','exports','module',playback)(id=>imports[id],api,{});
  return {api,players,work};
}

test('late in a song, 4→1→4, rapid solo changes and paused clicks only change native stem levels',async t=>{
  const {api,players,work}=instrumentDevice();
  t.after(()=>api.stopPlayback());
  const ids=['drums','keys','bass','violin'],progress=[],errors=[];
  const bpm=120,ticksPerSecond=960,end=240*ticksPerSecond,offset=end-2*ticksPerSecond;
  const notes=ids.map((part,i)=>({part,pitch:[36,64,40,79][i],start:offset,duration:2*ticksPerSecond,velocity:80}));
  await api.playArrangement(notes,bpm,{lengthTicks:end,startTick:offset,
    onProgress:tick=>progress.push(tick),onMixError:error=>errors.push(error)});
  assert.equal(players.length,4);
  const stems=ids.map(id=>players.find(p=>p.sources[0].uri.includes('-'+id+'-')));
  assert(stems.every(Boolean),'each warmed playlist has the WAV for its own instrument');
  for (const player of players) player.report();
  assert(players.every(p=>p.playing));
  function advance(seconds) {
    for (const player of players) player.currentTime=seconds;
    for (const player of players) player.report();
  }
  advance(.08);
  const nativeTimes=()=>players.map(p=>[p.currentIndex,p.currentTime]);
  const flags=()=>stems.map(p=>p.volume===0);
  const clock=nativeTimes(),elapsed=progress.at(-1);
  assert(elapsed>offset);
  const baseline=work.length;
  api.setPlaybackMuted(['drums','keys','violin']);
  assert.deepEqual(flags(),[true,true,false,true]);
  api.setPlaybackMuted([]);
  assert.deepEqual(flags(),[false,false,false,false]);
  api.setPlaybackPart('violin');
  assert.deepEqual(flags(),[true,true,true,false]);
  api.setPlaybackPart('keys');
  assert.deepEqual(flags(),[true,false,true,true]);
  api.setPlaybackMuted(['drums','bass']);
  api.setPlaybackPart(null);
  assert.deepEqual(flags(),[true,false,true,false]);
  assert.deepEqual(nativeTimes(),clock);
  assert(players.every(p=>p.playing));
  assert.deepEqual(work.slice(baseline),[]);
  assert.equal(progress.at(-1),elapsed);
  advance(.12);
  assert(progress.at(-1)>elapsed);
  api.pausePlayback();
  const paused=nativeTimes(),pausedWork=work.length;
  api.setPlaybackPart('bass');
  assert.deepEqual(flags(),[true,true,false,true]);
  assert(players.every(p=>!p.playing));
  assert.deepEqual(nativeTimes(),paused);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(work.slice(pausedWork),[]);
  assert.deepEqual(errors,[]);
});
