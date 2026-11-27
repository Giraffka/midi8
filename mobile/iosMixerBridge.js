import {fromByteArray} from 'base64-js';
import {setAudioModeAsync} from 'expo-audio';
import {BLOCK, RATE, prepareWave} from './synth';

let host=null;
let current=null;
let sequence=0;
// The same WKWebView may outlive a Fast Refresh of this module.
const generation=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
const yieldToControls=()=>new Promise(resolve=>setTimeout(resolve,0));

function command(session,type,fields) {
  host.send({type,sessionId:session.id,...fields});
}

function finish(session,error) {
  if (current!==session) return;
  stopPlayback();
  session.onEnd?.(error);
}

function startIfReady(session) {
  if (current!==session || !host?.ready || !session.wave || session.started) return;
  clearTimeout(session.timeout);
  session.started=true;
  try {
    command(session,'start',{sampleRate:RATE,totalFrames:session.wave.frames,parts:session.stems.map(s=>s.part),
      mutedParts:session.mutedParts,soloPart:session.soloPart,mixRevision:session.mixRevision});
    if (current===session && session.paused) sendPause(session);
  } catch(error) {finish(session,error);}
}

export function attachIosMixer(sendCommand) {
  if (host) host.detach();
  const attached={send:sendCommand,ready:false,detach(){
    if (host!==attached) return;
    const session=current;
    if (session) finish(session,Error('Аудиомикшер отключился. Запустите воспроизведение ещё раз.'));
    host=null;
  }};
  host=attached;
  return attached.detach;
}

function updateProgress(session,frame) {
  if (!Number.isSafeInteger(frame) || frame<session.frame || !session.wave) return;
  session.frame=Math.min(frame,session.wave.frames);
  const tick=Math.min(session.wave.endTick,Math.round((session.wave.firstFrame+session.frame)/session.wave.framesPerTick));
  if (tick!==session.tick) {session.tick=tick;session.onProgress?.(tick);}
}

async function sendChunk(session,startFrame) {
  if (!session.started || session.rendering || startFrame!==session.nextFrame || startFrame>=session.wave.frames) return;
  const frames=Math.min(BLOCK,session.wave.frames-startFrame);
  const pcm={};
  session.rendering=true;
  try {
    for (const stem of session.stems) {
      // Let a tap, seek, or replacement session run between expensive PCM blocks.
      await yieldToControls();
      if (current!==session) return;
      const block=stem.pcm.next().value;
      if (block?.byteLength!==2*frames) throw Error('Не удалось подготовить звук.');
      pcm[stem.part]=fromByteArray(block);
    }
    if (current!==session) return;
    session.nextFrame+=frames;
    session.rendering=false;
    command(session,'chunk',{startFrame,frames,pcm});
  } catch(error) {finish(session,error);}
}

export function handleIosMixerMessage(event) {
  if (!event || !host) return;
  const session=current;
  if (event.type==='ready') {
    host.ready=true;
    if (session) startIfReady(session);
    return;
  }
  if (!session || event.sessionId!==session.id || !session.started) return;
  switch(event.type) {
    case 'need': void sendChunk(session,event.startFrame);break;
    case 'progress':
    case 'playing': if (!session.paused) updateProgress(session,event.frame);break;
    case 'paused':
      if (!event.interrupted && session.expectedPauses>0) {
        session.expectedPauses--;
        if (session.paused) updateProgress(session,event.frame);
      } else {
        updateProgress(session,event.frame);
        if (current===session && !session.paused) {session.paused=true;session.onPause?.();}
      }
      break;
    case 'ended':
      updateProgress(session,session.wave.frames);
      finish(session);
      break;
    case 'error':
      finish(session,Error(event.message || 'Ошибка аудиомикшера.'));
      break;
  }
}

export function stopPlayback() {
  const session=current;
  if (!session) return;
  current=null;
  clearTimeout(session.timeout);
  if (session.started && host?.ready) {
    try {command(session,'stop');} catch {} // A lost WebView can no longer receive commands.
  }
}

function setMix(soloPart,mutedParts) {
  const session=current;
  if (!session) return;
  const previousSolo=session.soloPart,previousMuted=session.mutedParts;
  session.soloPart=soloPart;
  session.mutedParts=mutedParts;
  session.mixRevision++;
  if (!session.started) return;
  try {command(session,'mix',{soloPart,mutedParts,mixRevision:session.mixRevision});}
  catch(error) {
    session.soloPart=previousSolo;session.mutedParts=previousMuted;
    session.onMixError?.(error,previousSolo,[...previousMuted]);
  }
}

export function setPlaybackPart(part) {
  if (current) setMix(part,current.mutedParts);
}

export function setPlaybackMuted(parts) {
  if (current) setMix(current.soloPart,[...new Set(parts)]);
}

function sendPause(session) {
  session.expectedPauses++;
  command(session,'pause');
}

export function pausePlayback() {
  const session=current;
  if (!session) return false;
  if (session.paused) return true;
  session.paused=true;
  if (session.started) {
    try {sendPause(session);} catch(error) {finish(session,error);return false;}
  }
  return true;
}

export function resumePlayback() {
  const session=current;
  if (!session) return false;
  if (!session.paused) return true;
  session.paused=false;
  if (session.started) {
    try {command(session,'resume');} catch(error) {finish(session,error);return false;}
  }
  return true;
}

export async function playArrangement(notes,bpm,{onProgress,onEnd,onPause,onMixError,lengthTicks,startTick=0,soloPart=null,mutedParts=[]}={}) {
  stopPlayback();
  if (!notes.length && lengthTicks==null) throw Error('Добавьте ноты для воспроизведения.');
  const duration=lengthTicks??notes.reduce((end,n)=>Math.max(end,n.start+n.duration),0);
  const session={id:generation+'-'+(++sequence),onProgress,onEnd,onPause,onMixError,soloPart,mutedParts:[...new Set(mutedParts)],
    stems:[],wave:null,started:false,paused:false,expectedPauses:0,frame:0,nextFrame:0,rendering:false,mixRevision:0,timeout:null};
  current=session;
  try {
    await setAudioModeAsync({playsInSilentMode:true});
    if (current!==session) return;
    const groups=new Map();
    for (const note of notes) {
      if (!groups.has(note.part)) groups.set(note.part,[]);
      groups.get(note.part).push(note);
    }
    let timing;
    for (const [part,events] of groups) {
      await yieldToControls();
      if (current!==session) return;
      const wave=prepareWave(events,bpm,duration,startTick);
      session.stems.push({part,pcm:wave.pcmBlocks()});
      timing=wave;
    }
    session.wave=timing??prepareWave([],bpm,duration,startTick);
    session.tick=session.wave.startTick;
    session.onProgress?.(session.tick);
    if (current!==session) return;
    if (session.wave.frames===0) {finish(session);return;}
    if (!host?.ready) {
      session.timeout=setTimeout(()=>finish(session,Error('Аудиомикшер не запустился. Попробуйте ещё раз.')),12000);
    }
    startIfReady(session);
  } catch(error) {
    if (current===session) {stopPlayback();throw error;}
  }
}

if (typeof module!=='undefined' && module.hot?.dispose) {
  module.hot.dispose(()=>{
    const session=current;
    stopPlayback();
    host=null;
    session?.onPause?.();
  });
}
