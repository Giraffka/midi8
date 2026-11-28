import {call, on} from './bridge';

// One module per editor page. The VST processor owns both clocks and generates
// audio and MIDI on the same track, including auditions while the DAW is stopped.
const subscribers = new Set();
let sequence = Date.now() % 0x7ffffffe;
let pending = null;
let current = null;
let mix = {soloPart:null, mutedParts:[]};
let mixChange = 0;
let pendingMix = null;
let received = 0;

function notify(snapshot) {
  for (const listener of subscribers) listener(snapshot);
}

function sameMix(a, b) {
  return a.soloPart === b.soloPart && a.mutedParts.length === b.mutedParts.length &&
    a.mutedParts.every(part => b.mutedParts.includes(part));
}

function receive(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.mutedParts)) return;
  received++;
  if (!pendingMix || sameMix(snapshot, pendingMix)) {
    mix = {mutedParts:snapshot.mutedParts, soloPart:snapshot.soloPart};
    pendingMix = null;
  }
  if (pending && snapshot.sequence !== pending.sequence) return;
  if (pending) clearTimeout(pending.timer);
  pending = null;
  current = {...snapshot, ...mix};
  notify(current);
}

on('transport', receive);
on('project', () => {
  if (pending) clearTimeout(pending.timer);
  pending = pendingMix = null;
  mixChange++;
  call('transport.get').then(receive).catch(error => notify({error}));
});

export function subscribeDesktopTransport(listener) {
  subscribers.add(listener);
  if (current) listener(current);
  const previous = received;
  call('transport.get').then(snapshot => {
    if (received === previous && subscribers.has(listener)) receive(snapshot);
  }).catch(error => { if (subscribers.has(listener)) listener({error}); });
  return () => subscribers.delete(listener);
}

function issue(method, params = {}) {
  if (pending) clearTimeout(pending.timer);
  sequence = sequence % 0x7ffffffe + 1;
  const request = {sequence};
  pending = request;
  // A suspended instrument track may not receive audio blocks. Avoid leaving
  // the Play button stuck or starting an old audition when the track wakes.
  request.timer = setTimeout(async () => {
    if (pending !== request) return;
    try { receive(await call('transport.get')); } catch {}
    if (pending !== request) return;
    pending = null;
    if (method === 'play' || method === 'resume') {
      sequence = sequence % 0x7ffffffe + 1;
      call('transport.stop', {sequence}).catch(() => {});
      notify({error:new Error('Включите мониторинг инструментальной дорожки midi8 в DAW и нажмите Play ещё раз.'), stopped:true});
    }
  }, 3000);
  return call('transport.' + method, {...params, sequence}).catch(error => {
    if (pending === request) { clearTimeout(request.timer); pending = null; }
    throw error;
  });
}

function command(method, params) {
  issue(method, params).catch(error => notify({error, stopped:true}));
}

function updateMix(next) {
  const revision = ++mixChange;
  const before = mix;
  mix = pendingMix = next;
  call('transport.mix', next).catch(error => {
    if (revision !== mixChange) return;
    mix = before;
    pendingMix = null;
    if (current) { current = {...current, ...before}; notify(current); }
    notify({error});
  });
}

export function setPlaybackPart(soloPart) { updateMix({...mix, soloPart}); }
export function setPlaybackMuted(parts) { updateMix({...mix, mutedParts:[...new Set(parts)]}); }

export function playArrangement(notes, bpm, {startTick = 0, soloPart = null, mutedParts = []} = {}) {
  const next = {soloPart, mutedParts};
  if (!sameMix(mix, next)) updateMix(next);
  return issue('play', {tick:Math.round(startTick)});
}
export function pausePlayback() {
  if (!pending && current?.status !== 'playing') return false;
  command('pause');
  return true;
}
export function resumePlayback() {
  if (!pending && current?.status !== 'paused') return false;
  command('resume');
  return true;
}
export function stopPlayback() { command('stop'); }
export function seekDesktopPlayback(tick, playing) {
  command(playing ? 'play' : 'seek', {tick:Math.round(tick)});
}
