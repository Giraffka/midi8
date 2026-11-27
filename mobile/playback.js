import {createAudioPlaylist, setAudioModeAsync} from 'expo-audio';
import {File, FileMode, Paths} from 'expo-file-system';
import {BLOCK, RATE, prepareWave, waveHeader} from './synth';

let current=null;
let pendingMix=null;
let sequence=0;
const MIX_POLL_MS=100;
const MIX_TIMEOUT_MS=7000;

function live(session) {
  return current===session || pendingMix===session;
}

function sessionFor(notes,bpm,options) {
  return {notes,bpm,...options,prefix:'struny-playback-'+Date.now()+'-'+(++sequence),
    items:[],playlist:null,subscription:null,waitingFor:null,paused:false,holding:false,seeking:false,
    lastTick:options.startTick??0,finishedIndex:-1,wave:null,primed:false,mixTimer:null,
    lastPlay:0,playAttempts:0,seekTime:0,seekLead:0,playCheck:null,renderYield:Date.now()};
}

function release(session) {
  if (!session) return;
  clearInterval(session.mixTimer);
  clearTimeout(session.playCheck);
  session.subscription?.remove();
  // Expo's Android focus registry and the underlying shared player have separate lifetimes.
  if (session.playlist) {
    try {session.playlist.destroy();} finally {session.playlist.release();}
  }
  for (const {file} of session.items) if (file.exists) file.delete();
}

// After an underrun, wait until the next complete WAV is available.
function playWhenReady(session) {
  if (session!==current || session.paused || session.holding || !session.playlist) return;
  if (session.waitingFor!==null) {
    const index=session.waitingFor;
    if (!session.items[index]) return;
    session.waitingFor=null;
    session.playlist.skipTo(index);
  }
  session.playlist.play();
  verifyPlayback(session);
}

// Expo's periodic status events stop when the player loses focus. Check the
// native clock independently so an interrupted session cannot look like playback.
function verifyPlayback(session) {
  if (session.playCheck!==null || session.paused || session.holding || session.waitingFor!==null) return;
  let observed=tickFromStatus(session,session.playlist.currentStatus);
  let lastAdvance=Date.now();
  function check() {
    session.playCheck=null;
    if (session!==current || session.paused || session.holding || session.waitingFor!==null) return;
    const player=session.playlist;
    const tick=tickFromStatus(session,player.currentStatus);
    if (tick>observed) {
      observed=tick;
      lastAdvance=Date.now();
      report(session,tick);
    }
    if ((player.playing || player.isBuffering || !player.isLoaded) && Date.now()-lastAdvance<MIX_TIMEOUT_MS) {
      session.playCheck=setTimeout(check,900);
      return;
    }
    pausePlayback();
    session.onPause?.();
  }
  session.playCheck=setTimeout(check,900);
}

function tickFromStatus(session,status) {
  const item=session.items[status?.currentIndex];
  if (!item || !Number.isFinite(status.currentTime)) return session.lastTick;
  const frame=Math.min(item.endFrame,item.startFrame+status.currentTime*RATE);
  const tick=Math.round((session.wave.firstFrame+frame)/session.wave.framesPerTick);
  return Math.min(session.wave.endTick,Math.max(session.lastTick,tick));
}

function report(session,tick) {
  if (tick===session.lastTick) return;
  session.lastTick=tick;
  session.onProgress?.(tick);
}

export function pausePlayback() {
  if (!current) return false;
  if (!current.paused) {
    current.paused=true;
    clearTimeout(current.playCheck);
    current.playCheck=null;
    current.playlist?.pause();
    report(current,tickFromStatus(current,current.playlist?.currentStatus));
  }
  return true;
}

export function resumePlayback() {
  if (!current) return false;
  if (current.paused) {
    current.paused=false;
    if (pendingMix) current.holding=true;
    else playWhenReady(current);
  }
  return true;
}

function cancelMix() {
  const discarded=pendingMix;
  pendingMix=null;
  release(discarded);
  if (current?.holding) {
    current.holding=false;
    playWhenReady(current);
  }
}

export function stopPlayback() {
  const old=current;
  current=null;
  cancelMix();
  release(old);
}

function failed(session,error) {
  if (session===pendingMix) {
    cancelMix();
    current?.onMixError?.(error,current.soloPart,[...current.mutedParts]);
  } else if (session===current) {
    stopPlayback();
    session.onEnd?.(error);
  }
}

// Prepare and start the replacement muted. Android may briefly buffer again after
// seekTo resolves, and iOS resolves its seek only when AVQueuePlayer completes it.
// Keep the outgoing native clock running until the new clock is at the same position.
function promote(next,old,anchor) {
  clearInterval(next.mixTimer);
  next.mixTimer=null;
  next.paused=old.paused;
  next.lastTick=anchor;
  current=next;
  pendingMix=null;
  old.playlist?.pause();
  next.playlist.muted=false;
  if (!next.paused) verifyPlayback(next);
  release(old);
  next.onProgress?.(anchor);
}

async function switchWhenReady(next) {
  if (next!==pendingMix || next.seeking || !next.playlist?.isLoaded) return;
  const old=current,player=next.playlist;
  try {
    const anchor=tickFromStatus(old,old.playlist?.currentStatus);
    const framesPerTick=next.wave.framesPerTick;
    const tolerance=old.paused?1:Math.ceil((old.playlist?.playing ? 0.075 : 0.25)*RATE/framesPerTick);
    const now=Date.now();
    if (next.primed) {
      if (old.paused && player.playing) player.pause();
      if (!old.paused && !player.playing) {
        if (next.playAttempts<2 && now-next.lastPlay>=250 && !player.isBuffering) {
          next.lastPlay=now;
          next.playAttempts++;
          player.play();
        }
        if (!player.playing) return;
      }
      const position=tickFromStatus(next,player.currentStatus);
      if (!old.paused && position<=next.primedTick) return;
      if (Math.abs(position-anchor)<=tolerance) {
        promote(next,old,anchor);
        return;
      }
      // A seek command can resolve before the new native position is available.
      if (now-next.seekTime<MIX_POLL_MS) return;
      next.primed=false;
      if (player.playing) player.pause();
    }
    const lead=old.paused || old.holding?0:next.seekLead;
    const target=Math.min(next.wave.endTick-1,anchor+lead);
    const frame=Math.max(0,Math.round(target*framesPerTick)-next.wave.firstFrame);
    const index=next.items.findIndex(item=>frame>=item.startFrame && frame<item.endFrame);
    if (index<0) return;
    next.seeking=true;
    const item=next.items[index];
    if (index!==player.currentIndex) player.skipTo(index);
    const seconds=(frame-item.startFrame)/RATE;
    if (Math.abs(player.currentTime-seconds)>.0005) await player.seekTo(seconds);
    if (next!==pendingMix || current!==old) return;
    next.seekTime=Date.now();
    next.seekLead=Math.round(Math.min(500,next.seekTime-now)*RATE/(1000*framesPerTick));
    next.seeking=false;
    next.primed=true;
    next.primedTick=target;
    if (!old.paused) {
      next.lastPlay=next.seekTime;
      next.playAttempts=1;
      player.play();
    }
    switchWhenReady(next);
  } catch (error) {failed(next,error);}
}

function statusChanged(session,status) {
  if (!live(session)) return;
  if (status.error) {failed(session,new Error(status.error.message || String(status.error)));return;}
  if (session===pendingMix) {switchWhenReady(session);return;}
  const index=status.currentIndex,item=session.items[index];
  if (!item) return;
  if (status.didJustFinish) {
    if (index<=session.finishedIndex) return;
    session.finishedIndex=index;
    if (item.endFrame===session.wave.frames) {
      stopPlayback();
      session.onProgress?.(session.wave.endTick);
      session.onEnd?.();
    } else {
      // Both native implementations send didJustFinish when their queue drains.
      // More files may already have been added by the time JS receives the event.
      const native=session.playlist.currentStatus;
      if (native.currentIndex<=index) {
        session.waitingFor=index+1;
        playWhenReady(session);
      } else if (!native.playing) playWhenReady(session);
    }
  } else if (!session.paused && !session.holding && status.playing) {
    report(session,tickFromStatus(session,status));
    if (status.isBuffering) verifyPlayback(session);
  } else verifyPlayback(session);
}

async function writeSection(session,pcm,frames) {
  const file=new File(Paths.cache,session.prefix+'-'+session.items.length+'.wav');
  file.create();
  let handle,ready=false;
  try {
    handle=file.open(FileMode.WriteOnly);
    await handle.writeBytes(waveHeader(frames));
    let remaining=frames;
    while (live(session) && remaining>0) {
      const block=pcm.next().value;
      await handle.writeBytes(block);
      remaining-=block.byteLength/2;
      if (Date.now()-session.renderYield>=20) {
        await new Promise(resolve=>setTimeout(resolve,0));
        session.renderYield=Date.now();
      }
    }
    ready=live(session);
    return ready?file:null;
  } finally {
    handle?.close();
    if (!ready && file.exists) file.delete();
  }
}

async function renderSession(session) {
  let notes=session.notes;
  if (session.soloPart) notes=notes.filter(note=>note.part===session.soloPart);
  else if (session.mutedParts.length) notes=notes.filter(note=>!session.mutedParts.includes(note.part));
  const wave=prepareWave(notes,session.bpm,session.lengthTicks,session.startTick);
  session.wave=wave;
  if (!wave.frames) {
    if (current===session) {
      stopPlayback();
      session.onEnd?.();
    } else cancelMix();
    return;
  }
  if (session===current) {
    session.onProgress?.(wave.startTick);
    await setAudioModeAsync({playsInSilentMode:true});
    if (!live(session)) return;
  }
  const pcm=wave.pcmBlocks();
  for (let startFrame=0; live(session) && startFrame<wave.frames;) {
    const index=session.items.length;
    const blocks=index===0 ? (wave.startTick?1:2) : index===1 ? 4 : 12;
    const frames=Math.min(blocks*BLOCK,wave.frames-startFrame);
    const file=await writeSection(session,pcm,frames);
    if (!file) return;
    if (!live(session)) {file.delete();return;}
    session.items.push({file,startFrame,endFrame:startFrame+frames});
    startFrame+=frames;
    const source={uri:file.uri};
    if (index===0) {
      session.playlist=createAudioPlaylist({sources:[source],updateInterval:100});
      if (session===pendingMix) session.playlist.muted=true;
      session.subscription=session.playlist.addListener('playlistStatusUpdate',s=>statusChanged(session,s));
      if (session===current) playWhenReady(session);
    } else {
      session.playlist.add(source);
      if (session.waitingFor===index) playWhenReady(session);
    }
    if (session===pendingMix) switchWhenReady(session);
  }
}

function sortedParts(parts) {
  return [...new Set(parts)].sort();
}

export async function playArrangement(notes,bpm,{onProgress,onEnd,onPause,onMixError,lengthTicks,startTick=0,soloPart=null,mutedParts=[]}={}) {
  stopPlayback();
  if (!notes.length && lengthTicks==null) throw Error('Добавьте ноты для воспроизведения.');
  if ((soloPart || mutedParts.length) && lengthTicks==null) lengthTicks=notes.reduce((end,n)=>Math.max(end,n.start+n.duration),0);
  const session=sessionFor(notes,bpm,{onProgress,onEnd,onPause,onMixError,lengthTicks,startTick,soloPart,mutedParts:sortedParts(mutedParts)});
  current=session;
  try { await renderSession(session); }
  catch(error) {if (current===session) {stopPlayback();throw error;}}
}

function sameSound(session,soloPart,mutedParts) {
  if (session.soloPart!==soloPart) return false;
  if (soloPart) return true;
  return session.mutedParts.length===mutedParts.length && session.mutedParts.every((part,i)=>part===mutedParts[i]);
}

function changeMix(soloPart,mutedParts) {
  const old=current;
  if (pendingMix && sameSound(pendingMix,soloPart,mutedParts)) {
    pendingMix.mutedParts=mutedParts;
    return;
  }
  cancelMix();
  if (sameSound(old,soloPart,mutedParts)) {
    old.mutedParts=mutedParts;
    return;
  }
  const {notes,bpm,onProgress,onEnd,onPause,onMixError}=old;
  const lengthTicks=old.wave.endTick;
  const startTick=tickFromStatus(old,old.playlist?.currentStatus);
  const next=sessionFor(notes,bpm,{lengthTicks,startTick,soloPart,mutedParts,onProgress,onEnd,onPause,onMixError});
  pendingMix=next;
  const deadline=Date.now()+MIX_TIMEOUT_MS;
  next.mixTimer=setInterval(()=>{
    if (next!==pendingMix) return;
    if (Date.now()>=deadline) failed(next,new Error('Не удалось переключить звук дорожек.'));
    else switchWhenReady(next);
  },MIX_POLL_MS);
  renderSession(next).catch(error=>failed(next,error));
}

export function setPlaybackPart(soloPart) {
  if (current) changeMix(soloPart,(pendingMix??current).mutedParts);
}

export function setPlaybackMuted(parts) {
  if (current) changeMix((pendingMix??current).soloPart,sortedParts(parts));
}

if (typeof module!=='undefined' && module.hot?.dispose) {
  module.hot.dispose(()=>{
    const session=current;
    if (!session) return;
    pausePlayback();
    stopPlayback();
    session.onPause?.();
  });
}
