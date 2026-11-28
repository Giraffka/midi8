// Static source is intentional: Hermes cannot serialize a compiled JS function
// into the separate JavaScript runtime of WKWebView.
export const IOS_MIXER_HTML = String.raw`<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
</head><body><script>
(function () {
  'use strict';
  const LOOKAHEAD_SECONDS = 2.3;
  const SCHEDULE_LEAD = 0.016;
  const GAIN_RAMP = 0.003;
  let active = null;

  function emit(type, session, fields) {
    const message = Object.assign({type}, session ? {sessionId: session.id} : {}, fields);
    window.ReactNativeWebView.postMessage(JSON.stringify(message));
  }

  function playFrame(s) {
    if (s.originTime === null) return s.frame;
    const elapsed = Math.max(0, s.context.currentTime - s.originTime);
    return Math.min(s.scheduledThrough, s.originFrame + Math.floor(elapsed * s.rate));
  }

  function clearSources(chunk) {
    for (const source of chunk.sources) {
      try { source.stop(); } catch (_) {}
      source.disconnect();
    }
    chunk.sources.length = 0;
    chunk.scheduled = false;
  }

  function release(s) {
    if (active !== s) return;
    active = null;
    clearInterval(s.timer);
    for (const chunk of s.chunks) clearSources(chunk);
    s.chunks.length = 0;
    for (const lane of s.lanes.values()) lane.node.disconnect();
    s.context.onstatechange = null;
    s.context.close().catch(function () {});
    try {
      if (s.audioSession && s.audioSession.type === 'playback') s.audioSession.type = s.previousType;
    } catch (_) {}
  }

  function fail(s, error) {
    if (active !== s) return;
    release(s);
    emit('error', s, {message: String(error.message || error)});
  }

  function updateMix(s, command, initial) {
    if (Number.isSafeInteger(command.mixRevision)) {
      if (!initial && command.mixRevision <= s.mixRevision) return;
      s.mixRevision = command.mixRevision;
    }
    const muted = new Set(command.mutedParts || []);
    const now = s.context.currentTime;
    for (const [part, lane] of s.lanes) {
      const audible = command.soloPart ? command.soloPart === part : !muted.has(part);
      const target = audible ? s.gain : 0;
      if (initial) {
        lane.node.gain.value = target;
        lane.from = lane.to = target;
        lane.start = lane.end = now;
      } else if (target !== lane.to) {
        // Preserve the in-flight envelope on a rapid reversal. This also
        // works on WebKit versions lacking cancelAndHoldAtTime.
        const fraction = lane.end > now ? Math.max(0, (now - lane.start) / (lane.end - lane.start)) : 1;
        const value = lane.from + (lane.to - lane.from) * fraction;
        const gain = lane.node.gain;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(value, now);
        gain.linearRampToValueAtTime(target, now + GAIN_RAMP);
        lane.from = value;
        lane.to = target;
        lane.start = now;
        lane.end = now + GAIN_RAMP;
      }
    }
  }

  function schedule(s, chunk) {
    const first = Math.max(chunk.start, s.originFrame);
    const when = s.originTime + (first - s.originFrame) / s.rate;
    for (const [part, buffer] of chunk.buffers) {
      const source = s.context.createBufferSource();
      source.buffer = buffer;
      source.connect(s.lanes.get(part).node);
      chunk.sources.push(source);
      source.start(when, (first - chunk.start) / s.rate, (chunk.end - first) / s.rate);
    }
    chunk.scheduled = true;
    s.scheduledThrough = chunk.end;
  }

  function pump(s) {
    if (active !== s || !s.intent) return;
    const frame = playFrame(s);
    while (s.chunks.length && s.chunks[0].end <= frame) {
      clearSources(s.chunks.shift());
    }
    if (frame >= s.total) {
      release(s);
      emit('ended', s, {frame: s.total});
      return;
    }
    if (s.originTime !== null && frame >= s.scheduledThrough) {
      // An underrun freezes at the very last available sample. Resume all
      // instruments at that sample once the next PCM arrives.
      s.frame = frame;
      s.originTime = null;
    }
    if (s.context.state === 'running' && !s.suspending && s.chunks.length) {
      if (s.originTime === null) {
        s.originFrame = frame;
        s.originTime = s.context.currentTime + SCHEDULE_LEAD;
      }
      for (const chunk of s.chunks) if (!chunk.scheduled) schedule(s, chunk);
      if (!s.announced) {
        s.announced = true;
        emit('playing', s, {frame});
      }
    }
    if (s.announced && s.lastReport !== frame) {
      s.lastReport = frame;
      emit('progress', s, {frame});
    }
    if (s.requested === null && s.received < s.total && (s.received - frame) / s.rate < LOOKAHEAD_SECONDS) {
      s.requested = s.received;
      emit('need', s, {startFrame: s.received});
    }
  }

  function pause(s, interrupted) {
    const frame = playFrame(s);
    s.frame = frame;
    s.originTime = null;
    s.scheduledThrough = frame;
    s.announced = s.intent = false;
    s.transition++;
    for (const chunk of s.chunks) clearSources(chunk);
    if (!interrupted && !s.suspending && s.context.state === 'running') {
      const pending = s.context.suspend().catch(function () {});
      s.suspending = pending;
      pending.then(function () { if (s.suspending === pending) s.suspending = null; });
    }
    emit('paused', s, {frame, interrupted});
  }

  function resume(s) {
    s.intent = true;
    s.resumeAt = Date.now();
    const transition = ++s.transition;
    function activate() {
      if (active !== s || s.transition !== transition) return;
      if (s.context.state === 'running') { pump(s); return; }
      s.context.resume().then(function () {
        if (active === s && s.transition === transition) pump(s);
      }).catch(function () {
        if (active === s && s.transition === transition) pause(s, true);
      });
    }
    if (s.suspending) s.suspending.then(activate);
    else activate();
    pump(s);
  }

  function start(command) {
    if (active) release(active);
    const {sessionId, sampleRate, totalFrames, parts} = command;
    if (!Number.isSafeInteger(totalFrames) || totalFrames < 0 ||
        !Number.isFinite(sampleRate) || sampleRate < 8000 || !Array.isArray(parts)) {
      throw Error('Некорректные параметры аудиомикшера.');
    }
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw Error('Аудиомикшер недоступен.');
    const context = new Context({latencyHint: 'interactive'});
    const gain = parts.length >= 5 ? 0.65 : parts.length > 1 ? 0.8 : 1;
    const s = {id: sessionId, context, rate: sampleRate, total: totalFrames, chunks: [],
      lanes: new Map(), gain, requested: null, received: 0,
      frame: 0, originTime: null, originFrame: 0, scheduledThrough: 0, transition: 0,
      suspending: null, announced: false, lastReport: -1, intent: false, mixRevision: -1};
    active = s;
    try {
      const audioSession = window.navigator.audioSession;
      if (audioSession && audioSession.type !== 'playback') {
        s.previousType = audioSession.type;
        audioSession.type = 'playback';
        s.audioSession = audioSession;
      }
    } catch (_) {}
    for (const part of new Set(parts)) {
      const node = context.createGain();
      node.connect(context.destination);
      s.lanes.set(part, {node});
    }
    updateMix(s, command, true);
    context.onstatechange = function () {
      if (active !== s || !s.intent) return;
      if (context.state === 'interrupted' ||
          (context.state === 'suspended' && s.originTime !== null && !s.suspending)) pause(s, true);
      else if (context.state === 'closed') fail(s, Error('Аудиомикшер остановлен системой.'));
      else pump(s);
    };
    s.timer = setInterval(function () {
      if (!s.intent) return;
      try {
        if (context.state !== 'running' && !s.suspending && Date.now() - s.resumeAt > 3000) pause(s, true);
        else pump(s);
      } catch (error) { fail(s, error); }
    }, 75);
    resume(s);
  }

  function receive(s, command) {
    const {startFrame, frames, pcm} = command;
    if (startFrame !== s.requested || startFrame !== s.received) return;
    if (!Number.isSafeInteger(frames) || frames < 1 || frames > 16384 || startFrame + frames > s.total) {
      throw Error('Некорректная длина аудиофрагмента.');
    }
    const buffers = new Map();
    for (const part of s.lanes.keys()) {
      const bytes = atob(pcm[part]);
      if (bytes.length !== frames * 2) throw Error('Неполный аудиофрагмент.');
      const buffer = s.context.createBuffer(1, frames, s.rate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < frames; i++) {
        const value = bytes.charCodeAt(i*2) | (bytes.charCodeAt(i*2+1) << 8);
        samples[i] = (value >= 32768 ? value - 65536 : value) / 32768;
      }
      buffers.set(part, buffer);
    }
    s.requested = null;
    s.received += frames;
    s.chunks.push({start: startFrame, end: s.received, buffers, sources: [], scheduled: false});
    pump(s);
  }

  function command(message) {
    const s = active;
    try {
      if (message.type === 'start') { start(message); return; }
      if (!s || message.sessionId !== s.id) return;
      switch (message.type) {
        case 'chunk': receive(s, message); break;
        case 'mix': updateMix(s, message, false); break;
        case 'pause': pause(s, false); break;
        case 'resume': if (!s.intent) resume(s); break;
        case 'stop': release(s); break;
      }
    } catch (error) {
      if (active && active.id === message.sessionId) fail(active, error);
      else emit('error', {id: message.sessionId}, {message: String(error.message || error)});
    }
  }

  window.midi8Mixer = {command};
  emit('ready', null);
})();
</script></body></html>`;

export default IOS_MIXER_HTML;
