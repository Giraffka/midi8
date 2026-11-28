const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {IOS_MIXER_HTML} = require('../mobile/iosMixerPage');

const sampleRate = 8000;
const waveform = (part, frame) => Math.round((part === 'bass' ? 10000 : 6500) *
  Math.sin(2 * Math.PI * (part === 'bass' ? 73 : 311) * frame / sampleRate));

function harness() {
  const events = [], contexts = [], timers = new Set();
  let wall = 0;
  class GainParam {
    value = 1;
    cancelScheduledValues() {}
    setValueAtTime(value, time) { this.point = {value, time}; }
    linearRampToValueAtTime(value, time) { this.ramp = {start:this.point, value, time}; }
    at(time) {
      if (!this.ramp) return this.value;
      const ramp = this.ramp;
      const fraction = Math.max(0, Math.min(1, (time-ramp.start.time)/(ramp.time-ramp.start.time)));
      return ramp.start.value+(ramp.value-ramp.start.value)*fraction;
    }
  }
  class Context {
    constructor() {
      this.currentTime = 0;
      this.state = 'suspended';
      this.destination = {};
      this.gains = [];
      this.sources = [];
      this.resumes = this.suspends = 0;
      contexts.push(this);
    }
    change(state) { this.state=state; this.onstatechange?.(); }
    async resume() { this.resumes++; this.change('running'); }
    async suspend() { this.suspends++; this.change('suspended'); }
    async close() { this.change('closed'); }
    createGain() {
      const node = {gain:new GainParam(),connect(){},disconnect(){}};
      this.gains.push(node);
      return node;
    }
    createBuffer(channels, frames, rate) {
      assert.equal(channels,1);
      const data=new Float32Array(frames);
      return {data,rate,getChannelData:()=>data};
    }
    createBufferSource() {
      const source = {
        connect(node){this.gain=node.gain;},
        start(when,offset,duration){Object.assign(this,{when,offset,duration});},
        stop(){this.stopped=true;},disconnect(){}
      };
      this.sources.push(source);
      return source;
    }
    output(lane) {
      let value = 0;
      for (const source of this.sources) {
        const age = this.currentTime-source.when;
        if (source.stopped || source.gain!==this.gains[lane].gain || age<0 || age>=source.duration) continue;
        const frame = Math.floor((source.offset+age)*source.buffer.rate);
        value += source.buffer.data[frame]*source.gain.at(this.currentTime);
      }
      return value;
    }
  }
  const audioSession = {type:'auto'};
  const window = {AudioContext:Context,navigator:{audioSession},
    ReactNativeWebView:{postMessage:raw=>events.push(JSON.parse(raw))}};
  const code = IOS_MIXER_HTML.match(/<script>([\s\S]+)<\/script>/)[1];
  vm.runInNewContext(code,{window,atob,Date:{now:()=>wall},
    setInterval:fn=>{timers.add(fn);return fn;},clearInterval:fn=>timers.delete(fn)});
  const command = (type,fields={})=>window.midi8Mixer.command({type,sessionId:'score',...fields});
  const start = (options={})=>command('start',{sampleRate,totalFrames:20*sampleRate,parts:['bass','keys'],...options});
  function advance(seconds, tick=true) {
    wall+=seconds*1000;
    for (const ctx of contexts) if (ctx.state==='running') ctx.currentTime+=seconds;
    if (tick) for (const timer of [...timers]) timer();
  }
  function feed(startFrame,frames=1600,parts=['bass','keys']) {
    const pcm = {};
    for (const part of parts) {
      const bytes = Buffer.alloc(frames*2);
      for (let i=0;i<frames;i++) bytes.writeInt16LE(waveform(part,startFrame+i),i*2);
      pcm[part]=bytes.toString('base64');
    }
    command('chunk',{startFrame,frames,pcm});
  }
  const ofType=type=>events.filter(event=>event.type===type);
  return {events,contexts,audioSession,timers,command,start,advance,feed,ofType};
}

test('the iOS mixer reserves headroom for five and six stems while preserving smaller mixes',()=>{
  const ids=['drums','keys','bass','violin','guitar1','guitar2'];
  for (const [count,gain] of [[1,1],[2,.8],[3,.8],[4,.8],[5,.65],[6,.65]]) {
    const h=harness();
    h.start({parts:ids.slice(0,count)});
    assert.deepEqual(h.contexts[0].gains.map(node=>node.gain.value),Array(count).fill(gain));
  }
});

test('rapid live switches and solo only change downstream gain on continuously scheduled PCM',()=>{
  const h=harness();
  assert.deepEqual(h.events,[{type:'ready'}]);
  h.start();const [ctx]=h.contexts;
  h.feed(0);h.feed(1600);
  assert.equal(h.audioSession.type,'playback');
  assert.equal(ctx.sources.length,4);
  assert.deepEqual(ctx.sources.map(s=>s.when),[.016,.016,.21600000000000003,.21600000000000003]);
  h.advance(.07);
  const work=()=>[ctx.sources.length,ctx.resumes,ctx.suspends,h.ofType('need').length,h.ofType('paused').length];
  const before=work();
  h.command('mix',{mutedParts:['bass']});
  h.advance(.001,false);
  const slope=ctx.gains[0].gain.at(ctx.currentTime);
  assert.ok(slope>0 && slope<.8);
  h.command('mix',{mutedParts:[]});
  assert.equal(ctx.gains[0].gain.at(ctx.currentTime),slope);
  h.advance(.004,false);
  assert.ok(Math.abs(ctx.output(0))>.001 && Math.abs(ctx.output(1))>.001);
  h.command('mix',{mutedParts:['keys','bass']});
  h.advance(.005);
  assert.equal(ctx.output(0),0);assert.equal(ctx.output(1),0);
  const quietFrame=h.ofType('progress').at(-1).frame;
  h.advance(.06);
  assert.ok(h.ofType('progress').at(-1).frame>quietFrame);
  h.command('mix',{soloPart:'keys',mutedParts:['keys','bass']});
  h.advance(.004);
  assert.equal(ctx.output(0),0);
  // Compare the resumed keyboard's decoded sample at the uninterrupted position.
  const sample=Math.floor((ctx.currentTime-ctx.sources[1].when)*sampleRate);
  assert.equal(ctx.output(1),waveform('keys',sample)*.8/32768);
  h.command('mix',{mutedParts:['keys']});h.advance(.005);
  assert.ok(Math.abs(ctx.output(0))>.001);assert.equal(ctx.output(1),0);
  assert.deepEqual(work(),before);
  assert.ok(ctx.sources.every(s=>!s.stopped));
});

test('mix revisions reject late clicks, duplicate commands and another session',()=>{
  const h=harness();h.start({mixRevision:8});h.feed(0);h.advance(.04);
  h.command('mix',{mixRevision:10,mutedParts:['bass']});
  h.command('mix',{mixRevision:9,mutedParts:[]});
  h.command('mix',{mixRevision:10,mutedParts:[]});
  h.command('mix',{sessionId:'previous',mixRevision:80,mutedParts:[]});
  h.advance(.006);
  const [ctx]=h.contexts;
  assert.equal(ctx.output(0),0);assert.ok(Math.abs(ctx.output(1))>.001);
  h.command('mix',{mixRevision:11,mutedParts:[]});h.advance(.006);
  assert.ok(Math.abs(ctx.output(0))>.001);
});

test('pause while priming, resume and a system interruption preserve the exact sample position',async()=>{
  const h=harness();h.start();
  h.command('pause');h.feed(0);
  const [ctx]=h.contexts;
  assert.equal(ctx.sources.length,0);
  assert.deepEqual(h.ofType('paused').at(-1),{type:'paused',sessionId:'score',frame:0,interrupted:false});
  h.command('resume');await new Promise(setImmediate);
  h.advance(.121);
  ctx.change('interrupted');
  const paused=h.ofType('paused').at(-1);
  assert.equal(paused.interrupted,true);assert.ok(paused.frame>0);
  assert.equal(ctx.output(0),0);
  ctx.change('running');h.advance(.4);
  assert.equal(ctx.output(0),0);
  h.command('resume');
  const resumed=ctx.sources.at(-1);
  assert.equal(resumed.offset,paused.frame/sampleRate);
  assert.equal(h.ofType('playing').at(-1).frame,paused.frame);
  h.advance(.025);
  assert.ok(Math.abs(ctx.output(1))>.001);
  h.command('stop');
  assert.equal(ctx.state,'closed');assert.equal(h.audioSession.type,'auto');assert.equal(h.timers.size,0);
});

test('a single pending request, bounded prefetch, exact recovery from starvation and true ending',()=>{
  const h=harness();h.start({totalFrames:4800});
  h.advance(.4);
  assert.equal(h.ofType('need').length,1);
  h.feed(0);h.advance(.8);
  assert.equal(h.ofType('progress').at(-1).frame,1600);
  h.advance(2);
  assert.deepEqual(h.ofType('need').map(e=>e.startFrame),[0,1600]);
  assert.equal(h.ofType('ended').length,0);
  h.feed(1600);h.feed(3200);
  const [ctx]=h.contexts;
  assert.equal(ctx.sources[2].offset,0);
  h.advance(.45);
  assert.deepEqual(h.ofType('ended'),[{type:'ended',sessionId:'score',frame:4800}]);
  assert.equal(h.ofType('paused').length,0);
  h.command('chunk',{startFrame:4800});h.advance(.5);
  assert.equal(h.ofType('ended').length,1);
  assert.equal(h.audioSession.type,'auto');
  const long=harness();long.start({totalFrames:600*sampleRate});
  for (let requests=0;requests<long.ofType('need').length;requests++) {
    assert.ok(requests<20);
    long.feed(long.ofType('need')[requests].startFrame);
  }
  const seconds=long.ofType('need').length*1600/sampleRate;
  assert.ok(seconds>=2.3 && seconds<2.5);
});

test('a stale stop or PCM delivery cannot affect its replacement and empty songs finish once',()=>{
  const h=harness();h.start();h.feed(0);h.advance(.04);
  h.start({sessionId:'replacement',totalFrames:0});
  assert.deepEqual(h.ofType('ended'),[{type:'ended',sessionId:'replacement',frame:0}]);
  assert.ok(h.contexts.every(ctx=>ctx.state==='closed'));
  h.command('stop');h.feed(1600);
  assert.equal(h.ofType('error').length,0);
  assert.equal(h.timers.size,0);
});
