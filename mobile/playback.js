import {createAudioPlaylist,setAudioModeAsync} from 'expo-audio';
import {File,FileMode,Paths} from 'expo-file-system';
import {Platform} from 'react-native';
import {BLOCK,RATE,prepareWave,waveHeader} from './synth';

let current=null,sequence=0;
const QUEUED_ITEMS=4;
const CHECK_MS=200;
const STALL_MS=7000;
const clamp=(v,low,high)=>Math.min(high,Math.max(low,v));

function dispose(session) {
  clearInterval(session.timer);
  for (const lane of session.lanes) {
    lane.subscription?.remove();
    // On Android destroy unregisters audio focus, and release frees the shared player.
    if (lane.player) {
      try {lane.player.destroy();} finally {lane.player.release();}
    }
  }
  for (const chunk of session.chunks) for (const file of chunk.files) if (file.exists) file.delete();
}

export function stopPlayback() {
  const session=current;
  current=null;
  if (session) dispose(session);
}

function finish(session,error) {
  if (session!==current) return;
  stopPlayback();
  if (!error) session.onProgress?.(session.wave.endTick);
  session.onEnd?.(error);
}

function position(session,status) {
  const chunk=session.chunks[status?.currentIndex];
  if (!chunk || !Number.isFinite(status.currentTime)) return session.frame;
  return clamp(chunk.start+Math.round(status.currentTime*RATE),chunk.start,chunk.end);
}

function report(session,frame) {
  if (frame<=session.frame) return;
  session.frame=frame;
  session.lastAdvance=Date.now();
  const tick=Math.min(session.wave.endTick,Math.round((session.wave.firstFrame+frame)/session.wave.framesPerTick));
  if (tick!==session.tick) {
    session.tick=tick;
    session.onProgress?.(tick);
  }
}

function route(session) {
  for (const lane of session.lanes) {
    const audible=session.soloPart?lane.part===session.soloPart:!session.mutedParts.includes(lane.part);
    const gain=audible && !lane.recovering ? session.gain : 0;
    if (lane.player && lane.gain!==gain) {
      if (Platform.OS==='ios') {
        // AVAudioSession can restore its pre-interruption volume. AVQueuePlayer's
        // independent isMuted flag keeps the current track selection through that restore.
        if (lane.gain===null) lane.player.volume=session.gain;
        lane.player.muted=gain===0;
      } else {
        // On Android the muted setter restores a cached previousVolume asynchronously.
        lane.player.volume=gain;
      }
      lane.gain=gain;
    }
  }
}

function configure(soloPart,mutedParts) {
  const session=current;
  if (!session) return;
  const oldSolo=session.soloPart,oldMuted=session.mutedParts;
  session.soloPart=soloPart;
  session.mutedParts=mutedParts;
  try {route(session);}
  catch(error) {
    session.soloPart=oldSolo;session.mutedParts=oldMuted;
    route(session);
    session.onMixError?.(error,oldSolo,[...oldMuted]);
  }
}

export function setPlaybackPart(soloPart) {
  if (current) configure(soloPart,current.mutedParts);
}

export function setPlaybackMuted(parts) {
  if (current) configure(current.soloPart,[...new Set(parts)]);
}

function rate(lane,value) {
  if (lane.rate===value) return;
  lane.player.playbackRate=value;
  lane.rate=value;
}

function begin(session) {
  if (session!==current || session.paused || session.started ||
      !session.lanes.every(lane=>lane.finished || lane.player?.isLoaded)) return;
  session.started=true;
  session.startedAt=session.lastAdvance=Date.now();
  route(session);
  // All decoders have the same WAV boundaries and are primed before the first play.
  for (const lane of session.lanes) if (!lane.finished) lane.player.play();
}

export function pausePlayback() {
  const session=current;
  if (!session) return false;
  if (session.paused) return true;
  session.paused=true;
  session.started=false;
  clearInterval(session.timer);
  session.timer=null;
  if (session.clock.player) report(session,position(session,session.clock.player.currentStatus));
  for (const lane of session.lanes) {
    lane.alignment++;
    lane.seeking=false;lane.recovering=false;
    lane.player?.pause();
    if (lane.player) rate(lane,1);
  }
  return true;
}

export function resumePlayback() {
  const session=current;
  if (!session) return false;
  if (session.paused) {
    session.paused=false;
    session.lastAdvance=Date.now();
    startChecking(session);
    begin(session);
  }
  return true;
}

async function realign(session,lane,frame) {
  const player=lane.player;
  if (lane.seeking || !player || session.paused) return;
  const target=Math.min(session.wave.frames-1,frame+lane.seekLead);
  const index=session.chunks.findIndex(chunk=>target>=chunk.start && target<chunk.end);
  if (index<0 || !session.chunks[index].files.length) return;
  const since=Date.now();
  if (!lane.recovering) lane.recoverySince=since;
  lane.recovering=true;lane.seeking=true;
  const attempt=++lane.alignment;
  try {
    route(session);
    rate(lane,1);
    player.pause();
    if (index!==player.currentIndex) player.skipTo(index);
    await player.seekTo((target-session.chunks[index].start)/RATE);
    if (current!==session || attempt!==lane.alignment) return;
    lane.seekLead=Math.round(Math.min(180,Date.now()-since)*RATE/1000);
    if (!session.paused) player.play();
  } catch(error) {finish(session,error);}
  finally {
    if (lane.alignment===attempt) {
      lane.seeking=false;
      lane.lastCorrection=Date.now();
    }
  }
}

function check(session) {
  if (current!==session || session.paused || !session.clock.player) return;
  const now=Date.now();
  if (!session.started) begin(session);
  const readings=session.lanes.map(lane=>lane.player?.currentStatus);
  if (!session.started || now-session.startedAt<350) {
    if (now-session.lastAdvance>STALL_MS) finish(session,new Error('Не удалось начать воспроизведение.'));
    return;
  }
  const clockIndex=session.lanes.indexOf(session.clock);
  const master=readings[clockIndex];
  const healthy=readings.findIndex((s,i)=>s?.playing && !s.isBuffering && !session.lanes[i].recovering);
  if (healthy>=0 && (!master.playing || master.isBuffering)) session.clock=session.lanes[healthy];
  const clock=session.clock.player.currentStatus;
  if (clock.playing && !clock.isBuffering) report(session,position(session,clock));
  if (now-session.lastAdvance>STALL_MS || (healthy<0 && !readings.some(s=>s?.isBuffering) &&
      now-session.lastAdvance>900)) {
    pausePlayback();
    session.onPause?.();
    return;
  }
  if (healthy<0) return;
  for (const [i,lane] of session.lanes.entries()) {
    if (lane===session.clock || lane.finished) continue;
    if (lane.recovering && now-lane.recoverySince>STALL_MS) {
      pausePlayback();
      session.onPause?.();
      return;
    }
    if (lane.seeking || lane.waiting!==null) continue;
    const s=readings[i];
    const skew=position(session,s)-session.frame;
    const distance=Math.abs(skew)/RATE;
    if (s.playing && !s.isBuffering && distance<.035) {
      rate(lane,1);
      if (lane.recovering) {lane.recovering=false;route(session);}
    } else if (s.playing && !s.isBuffering && distance<.12 && !lane.recovering) {
      // Independent native sample clocks can drift slightly over a long song.
      rate(lane,skew>0 ? 0.975 : 1.025);
    } else if (s.isBuffering) {
      if (!lane.recovering && distance>.12) {
        lane.recoverySince=now;lane.recovering=true;
        route(session);
      }
    } else if (now-lane.lastCorrection>450) {
      realign(session,lane,session.frame);
    }
  }
}

function startChecking(session) {
  clearInterval(session.timer);
  session.timer=setInterval(()=>{
    try {check(session);} catch(error) {finish(session,error);}
  },CHECK_MS);
}

function resumeQueued(session,lane) {
  if (lane.waiting===null || !session.chunks[lane.waiting] || lane.player.trackCount<=lane.waiting) return;
  const i=lane.waiting;lane.waiting=null;
  lane.player.skipTo(i);
  if (session.started && !session.paused) lane.player.play();
}

function statusChanged(session,lane,status) {
  if (current!==session) return;
  if (status.error) {finish(session,new Error(status.error.message || String(status.error)));return;}
  if (session.paused) {
    // iOS may resume the interrupted AVQueuePlayer on its own after a call.
    if (status.playing && lane.player.playing) lane.player.pause();
  } else if (!session.started) begin(session);
  if (status.didJustFinish) {
    const index=status.currentIndex,chunk=session.chunks[index];
    if (!chunk || lane.endedIndex>=index) return;
    lane.endedIndex=index;
    if (chunk.end===session.wave.frames) {
      lane.finished=true;
      if (lane===session.clock) finish(session);
    } else if (lane.player.currentIndex<=index) {
      lane.waiting=index+1;
      resumeQueued(session,lane);
    }
  } else if (lane===session.clock && session.started && !session.paused && status.playing && !status.isBuffering) {
    report(session,position(session,status));
  }
  if (current===session) refill(session);
}

async function writeWave(session,lane,index,frames) {
  const file=new File(Paths.cache,session.prefix+'-'+(lane.part??'clock')+'-'+index+'.wav');
  let handle,ready=false;
  try {
    file.create();handle=file.open(FileMode.WriteOnly);
    await handle.writeBytes(waveHeader(frames));
    let remaining=frames;
    while (remaining>0 && current===session) {
      const block=lane.pcm.next().value;
      await handle.writeBytes(block);
      remaining-=block.byteLength/2;
      if (Date.now()-session.lastYield>=15) {
        await new Promise(resolve=>setTimeout(resolve,0));
        session.lastYield=Date.now();
      }
    }
    ready=current===session;
    return ready?file:null;
  } finally {
    handle?.close();
    if (!ready && file.exists) file.delete();
  }
}

function headIndex(session) {
  return session.clock.player?.currentIndex??0;
}

async function fill(session) {
  while (current===session && session.rendered<session.wave.frames &&
      session.chunks.length<headIndex(session)+QUEUED_ITEMS) {
    const index=session.chunks.length,start=session.rendered;
    const frames=Math.min((index===0?1:4)*BLOCK,session.wave.frames-start);
    const files=[];
    let committed=false;
    try {
      for (const lane of session.lanes) {
        const file=await writeWave(session,lane,index,frames);
        if (!file || current!==session) {if (file?.exists) file.delete();return;}
        files.push(file);
      }
      session.chunks.push({start,end:start+frames,files});
      session.rendered=start+frames;
      committed=true;
      for (const [i,lane] of session.lanes.entries()) {
        const source={uri:files[i].uri};
        if (!lane.player) {
          lane.player=createAudioPlaylist({sources:[source],updateInterval:100});
          lane.subscription=lane.player.addListener('playlistStatusUpdate',s=>statusChanged(session,lane,s));
        } else {
          lane.player.add(source);
          resumeQueued(session,lane);
        }
      }
      route(session);
      begin(session);
    } finally {
      if (!committed) for (const file of files) if (file.exists) file.delete();
    }
  }
  // Native players may still reference their current and immediately preceding WAV.
  const earliest=Math.min(...session.lanes.map(lane=>lane.player?.currentIndex??0));
  while (current===session && session.discarded<earliest-1) {
    const chunk=session.chunks[session.discarded++];
    for (const file of chunk.files) if (file.exists) file.delete();
    chunk.files=[];
  }
}

function refill(session,initial=false) {
  if (session.rendering || session.rendered>=session.wave.frames || session.chunks.length>=headIndex(session)+QUEUED_ITEMS) return;
  session.rendering=true;
  return fill(session).catch(error=>{
    if (session!==current) return;
    if (initial) throw error;
    finish(session,error);
  }).finally(()=>{session.rendering=false;});
}

export async function playArrangement(notes,bpm,{onProgress,onEnd,onPause,onMixError,lengthTicks,startTick=0,soloPart=null,mutedParts=[]}={}) {
  stopPlayback();
  if (!notes.length && lengthTicks==null) throw Error('Добавьте ноты для воспроизведения.');
  const duration=lengthTicks??notes.reduce((end,n)=>Math.max(end,n.start+n.duration),0);
  const groups=new Map();
  for (const note of notes) {
    if (!groups.has(note.part)) groups.set(note.part,[]);
    groups.get(note.part).push(note);
  }
  if (!groups.size) groups.set(null,[]);
  const lanes=Array.from(groups,([part,events])=>{
    const wave=prepareWave(events,bpm,duration,startTick);
    return {part,wave,pcm:wave.pcmBlocks(),player:null,gain:null,rate:1,waiting:null,
      endedIndex:-1,finished:false,seeking:false,recovering:false,recoverySince:0,alignment:0,lastCorrection:0,seekLead:0};
  });
  const wave=lanes[0].wave;
  const gain=lanes.length>=5 ? 0.65 : lanes.length>1 ? 0.8 : 1;
  const session={prefix:'struny-stems-'+Date.now()+'-'+(++sequence),lanes,clock:lanes[0],wave,frame:0,tick:wave.startTick,
    soloPart,mutedParts:[...new Set(mutedParts)],gain,onProgress,onEnd,onPause,onMixError,
    chunks:[],discarded:0,rendered:0,rendering:false,started:false,paused:false,timer:null,lastYield:Date.now(),lastAdvance:Date.now()};
  current=session;
  if (!wave.frames) {finish(session);return;}
  session.onProgress?.(session.tick);
  try {
    await setAudioModeAsync({playsInSilentMode:true});
    if (current!==session) return;
    startChecking(session);
    await refill(session,true);
  } catch(error) {
    if (current===session) {stopPlayback();throw error;}
  }
}

if (typeof module!=='undefined' && module.hot?.dispose) {
  module.hot.dispose(()=>{
    const session=current;
    if (session) {pausePlayback();stopPlayback();session.onPause?.();}
  });
}
