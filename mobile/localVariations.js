// Two companion kick riffs per genre. The backbeat, subdivisions and drum kit
// still come from that genre's pattern in engine.js. Steps are sixteenth notes.
const rhythms={
  metal:[[0,2,5,8,10,13,14],[0,3,6,7,8,11,14,15]],
  death:[[0,1,2,3,4,6,7,8,9,10,11,12,13,15],[0,2,3,4,5,6,7,8,10,11,12,13,14,15]],
  heavy:[[0,2,3,4,6,7,8,10,11,14],[0,3,4,6,7,8,11,12,14,15]],
  black:[[0,2,4,6,8,10,12,14,15],[0,2,4,6,7,8,10,12,14]],
  groove:[[0,3,6,8,11,13],[0,2,5,8,10,11,15]],
  ballad:[[0,7,8],[0,8,14]],
  sludge:[[0,5,8,11,14],[0,3,6,8,13]],
  doom:[[0,6,12],[0,8,14]],
  nu:[[0,2,7,8,13],[0,3,6,10,14]],
  dnb:[[0,7,10],[0,3,10,14]],
  prog:[[0,3,6,9,12,14],[0,3,5,8,11,14]],
  thrash:[[0,1,4,7,8,11,12,15],[0,3,4,5,8,11,12,13]],
  metalcore:[[0,2,5,7,10,14],[0,3,6,10,11,14]],
  rock:[[0,6,8,14],[0,3,8,10,15]],
  funk:[[0,3,7,8,11,15],[0,5,6,10,13]],
  hiphop:[[0,6,9,14],[0,3,7,10,15]],
  house:[[0,4,8,12],[0,4,8,12]],
  bossa:[[0,6,8,15],[0,7,8,14]],
  soul:[[0,3,8,11],[0,6,9,14]]
};

// Alternative eight-bar harmonic cycles, grouped by the way the styles use pedal tones.
const progressions={
  pedal:[[0,0,6,0,5,3,6,4],[0,5,0,6,0,3,1,4]],
  slow:[[0,0,3,3,5,5,4,4],[0,5,5,3,0,6,3,4]],
  pop:[[0,3,5,4,0,3,1,4],[0,4,5,3,1,3,4,0]],
  dance:[[0,0,3,5,0,6,3,4],[0,5,6,3,0,3,5,4]],
  soul:[[0,3,1,4,2,5,1,4],[0,5,2,3,1,4,3,0]]
};
const family={
  metal:'pedal',death:'pedal',heavy:'pedal',black:'pedal',groove:'pedal',nu:'pedal',prog:'pedal',thrash:'pedal',metalcore:'pop',
  sludge:'slow',doom:'slow',ballad:'pop',rock:'pop',dnb:'dance',hiphop:'dance',house:'dance',
  funk:'soul',bossa:'soul',soul:'soul'
};
const previous=new Map();
const kickLockedStyles=new Set(['metal','groove','nu','dnb','thrash','metalcore']);

function seededRandom(seed) {
  let state=2166136261;
  for (const ch of String(seed)) state=Math.imul(state^ch.charCodeAt(0),16777619);
  return ()=>{
    state=(state+0x6d2b79f5)>>>0;
    let x=Math.imul(state^(state>>>15),state|1);
    x^=x+Math.imul(x^(x>>>7),x|61);
    return ((x^(x>>>14))>>>0)/4294967296;
  };
}

function chooseVariation(genre,baseDegrees,seed) {
  const random=seed==null ? Math.random : seededRandom(seed);
  const last=seed==null ? previous.get(genre) : null;
  const options={};
  for (const [field,count] of Object.entries({harmony:3,drums:3,bass:3,keys:3,violin:4,turnaround:3,guitar1:5,guitar2:5})) {
    // Draw uniformly from the remaining alternatives, without a retry loop.
    const other=last?.[field];
    const draw=Math.floor(random()*(other==null?count:count-1));
    options[field]=other!=null && draw>=other ? draw+1 : draw;
  }
  if (seed==null) previous.set(genre,options);
  const cycles=[baseDegrees,...progressions[family[genre]]];
  return {...options,degrees:cycles[options.harmony],pulses:rhythms[genre],random};
}

function drumPattern(plan,baseKicks,baseHats,open,bar) {
  if (!plan.drums) return {kicks:baseKicks,hats:baseHats,open};
  const reply=(bar%4===3 ? 1 : 0);
  const kicks=plan.pulses[(plan.drums-1+reply)%2];
  const hats=new Set(baseHats);
  // Articulate the last beat as a short turnaround. Four-on-the-floor keeps
  // all four kicks; its offbeat open hats, closed pickups and rests vary.
  const pickup=plan.drums===1 ? 15 : 13;
  if (hats.has(pickup)) hats.delete(pickup); else hats.add(pickup);
  const openSteps=new Set(open);
  if (plan.drums===1) {openSteps.delete(6);openSteps.add(14);}
  else {openSteps.delete(14);openSteps.add(6);}
  return {kicks,hats:[...hats].sort((a,b)=>a-b),open:[...openSteps]};
}

function bassPattern(plan,base,kicks,genre) {
  const locked=kickLockedStyles.has(genre);
  // Variations can change the kick pattern. Move nearby riff attacks onto the
  // actual kick without moving the downbeat or erasing the between-kick notes.
  const aligned=new Map();
  for (const [step,tone,length] of base) {
    const near=locked && plan.drums && !kicks.includes(step) ? kicks.find(k=>Math.abs(k-step)===1) : null;
    const at=near!=null && !base.some(other=>other[0]===near) && !aligned.has(near) ? near : step;
    aligned.set(at,[at,tone,length]);
  }
  base=[...aligned.values()].sort((a,b)=>a[0]-b[0]);
  if (!plan.bass) return base.map(([step,tone,gate],i)=>[step,tone,Math.min(gate,(base[i+1]?.[0]??16)-step)]);
  const sourceSteps=new Map(base.map(event=>[event[0],event]));
  const steps=plan.bass===1 ? kicks : [...new Set([...sourceSteps.keys(),15])].sort((a,b)=>a-b);
  const contour=plan.bass===1 ? [0,'fifth',0,0,0,0,'fifth',0] : [0,'fifth',0,0,0,'third',0,0];
  return steps.map((step,i)=>{
    const original=sourceSteps.get(step);
    const tone=i===0 || (locked && step%8===0) ? 0 : i===steps.length-1 ? (plan.bass===1 ? 'fifth' : 'third') :
      (original && i%3===0 ? original[1] : contour[i%contour.length]);
    const space=(steps[i+1]??16)-step;
    const gate=genre==='dnb' && plan.bass===1 ? space*.85 : original?.[2] ?? (plan.bass===1 ? space*.83 : space*.68);
    return [step,tone,Math.min(gate,space)];
  });
}

function voiceChord(plan,bar,index,step,length,tones,scaleTone,put) {
  if (!plan.keys) {
    for (const pitch of tones) put('keys',pitch,step,length,step%4===0?76:67);
    return;
  }
  const pitches=[...new Set(tones)].sort((a,b)=>a-b);
  if (pitches.length===1) {
    const melody=plan.keys===1 ? [0,4,2,4] : [4,2,0,2];
    const pitch=index%3===0 ? pitches[0] : scaleTone(melody[(index+bar)%4],pitches[0]);
    put('keys',pitch,step,Math.max(.25,length*(plan.keys===1?.9:.67)),75);
    return;
  }
  if (plan.keys===1) {
    const upper=pitches.slice(1);
    upper.push(pitches[0]+12);
    // Alternate the chord with a light offbeat answer. Even when a compact
    // inversion shares its pitches with the original, its attacks differ.
    const delay=index%2===1 ? .5 : 0;
    for (const pitch of new Set(upper)) put('keys',pitch,step+delay,length*.92-delay,72);
  } else {
    const spread=Math.min(length*.35,.65);
    pitches.forEach((pitch,i)=>{
      const delay=spread*i/(pitches.length-1);
      put('keys',pitch,step+delay,Math.max(.15,length-delay),74-i*2);
    });
  }
}

// Written as sixteenths: rhythm articulation and attacks, then the lead's entries.
// Guitar 1 plays the groove, while Guitar 2 has its own breath and contour.
const guitarPhrases={
  metal:    ['mute',[0,2,6,8,11,14], [0,5,11]],
  death:    ['mute',[0,1,4,6,8,12,14], [2,6,11,13]],
  heavy:    ['mute',[0,2,3,8,10,11], [0,5,10,14]],
  black:    ['pick',[0,2,4,6,8,10,12,14], [2,8,13]],
  groove:   ['mute',[0,3,6,9,13], [2,7,12]],
  ballad:   ['pick',[0,3,6,9,12], [1,7,12]],
  sludge:   ['ring',[0,5,9,14], [0,7,13]],
  doom:     ['ring',[0,10], [2,9]],
  nu:       ['mute',[0,3,8,10,15], [2,6,12]],
  dnb:      ['chop',[2,7,11], [0,8,13]],
  prog:     ['pick',[0,3,6,8,11,14], [2,5,9,13]],
  rock:     ['ring',[0,6,8,14], [0,5,10,14]],
  funk:     ['chop',[1,3,6,10,13,15], [0,5,9,14]],
  hiphop:   ['pick',[0,5,10], [2,9,14]],
  house:    ['chop',[2,6,10,14], [0,5,12]],
  bossa:    ['pick',[0,3,6,8,11,14], [1,5,10,14]],
  soul:     ['ring',[0,5,11], [2,7,10,14]],
  thrash:   ['mute',[0,1,4,7,8,11,14], [2,7,11]],
  metalcore:['mute',[0,2,5,7,10,14], [1,6,12]]
};
const openingVoicings=[[0,4],[0],[4],[0,7],[2,4]];
const pickedDegrees=[0,4,2,7,4,2];
const leadOpenings=[0,2,4,2,4];

function writeGuitars(genre,plan,bar,rhythmRoot,leadRoot,interval,violinEntries,enabled,put) {
  const [feel,strums,lead]=guitarPhrases[genre];
  if (enabled.has('guitar1')) {
    for (const [i,step] of strums.entries()) {
      const space=(strums[i+1]??16)-step;
      const strong=step%8===0;
      const gate=feel==='mute'?Math.min(space*.82,strong?2.1:1.15):
        feel==='chop'?Math.min(space*.64,1.25):space*.9;
      let degrees;
      if (i===0) degrees=openingVoicings[plan.guitar1];
      else if (feel==='pick') degrees=[pickedDegrees[(i+plan.guitar1+bar%2)%pickedDegrees.length]];
      else if (feel==='mute') degrees=strong?[0,4]:[i%3===0 && bar%2===1 ? 4 : 0];
      else if (feel==='chop') degrees=i%2 ? [2,4] : [0,4];
      else degrees=i%2 ? [4,7] : [0,4];
      // A downstroke rolls over adjacent strings. Both notes release together.
      degrees.forEach((d,string)=>{
        const delay=string*(feel==='ring'?.14:.06);
        put('guitar1',rhythmRoot+interval(d),step+delay,gate-delay,strong?78:67);
      });
    }
  }
  if (enabled.has('guitar2')) {
    const contour=bar%2===0 ? [4,2,7] : [2,4,0];
    for (const [i,entry] of lead.entries()) {
      const step=entry+(i===0 && plan.guitar2>=3?.5:0);
      const space=(lead[i+1]??16)-step;
      const degree=i===0?leadOpenings[plan.guitar2]:contour[(i-1+plan.guitar2)%contour.length];
      // The two upper voices share the phrase. Let the guitar sing in the
      // violin's rests and shorten its replies when the bow enters.
      let gate=space*(i===lead.length-1?.65:.79);
      for (const [from,to] of violinEntries) {
        if (to<=step || from>=step+gate) continue;
        gate=Math.min(gate,from>step?from-step:1.25);
      }
      put('guitar2',leadRoot+interval(degree),step,gate,i===0?77:72);
    }
  }
}

module.exports={chooseVariation,drumPattern,bassPattern,voiceChord,writeGuitars};
