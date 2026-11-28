const {MAX_NOTES,makeNote}=require('./engine');
const {ticksPerBar,ticksPerBeat}=require('./meter');
const {SECTION_TYPES}=require('./sectionMarkers');

function planSections(types,length,barTicks,beatTicks) {
  if (!Number.isSafeInteger(length) || length<types.length) throw Error('Некорректная длительность MIDI-проекта.');
  // Prefer phrase boundaries; even a one-second clip can contain all six parts.
  const unit=[4*barTicks,barTicks,beatTicks,beatTicks/4,1].find(size=>size*types.length<=length);
  const weight=types.reduce((sum,type)=>sum+type.defaultBars,0);
  let start=0, usedWeight=0;
  return types.map(({id,label,defaultBars},index)=>{
    usedWeight+=defaultBars;
    const remaining=types.length-index-1;
    const ideal=Math.round(length*usedWeight/weight/unit)*unit;
    const end=remaining ? Math.max(start+unit,Math.min(ideal,(Math.floor(length/unit)-remaining)*unit)) : length;
    const section={type:id,label,start,lengthTicks:end-start};
    start=end;
    return section;
  });
}

// Select whole attacks (including every pitch of a chord), without snapping the player's timing.
function feel(type,progress,beat,beatTicks) {
  switch (type) {
    case 'intro': return [progress<.5?beatTicks:beatTicks/2, -24+21*progress, .96];
    case 'verse': return [0,-5,1];
    case 'chorus': return [0,beat?9:4,1];
    case 'bridge': return [beatTicks/2,beat?-9:-2,.92];
    case 'breakdown': return [2*beatTicks,beat?11:5,.52];
    case 'outro': return [progress<.6?beatTicks/2:beatTicks, -5-23*progress,1];
  }
}

function windowNotes(source,from,length) {
  const end=from+length;
  const freshHarmony=source.some(n=>n.part!=='drums' && n.start===from);
  return source.filter(n=>n.start<end && (n.start>=from ||
    (!freshHarmony && n.part!=='drums' && n.start+n.duration>from))).map(n=>{
    const start=Math.max(from,n.start);
    return {...n,start:start-from,duration:Math.min(end,n.start+n.duration)-start};
  });
}

function fitPhrase(material,sourceLength,section) {
  const length=section.lengthTicks;
  if (length===sourceLength) return material;
  if (length<sourceLength) {
    // Fitting the whole phrase preserves late entries in clips shorter than the API motif.
    const position=tick=>Math.round(tick*length/sourceLength);
    return material.map(n=>{
      const start=Math.min(length-1,position(n.start));
      return {...n,start,duration:Math.max(1,position(n.start+n.duration)-start)};
    });
  }
  const notes=[];
  for (let at=0;at<length;at+=sourceLength) {
    const remaining=Math.min(sourceLength,length-at);
    // Use the authored ending of an outro even when the final measure is incomplete.
    const window=remaining===sourceLength ? material :
      windowNotes(material,section.type==='outro'?sourceLength-remaining:0,remaining);
    for (const n of window) notes.push({...n,start:at+n.start});
  }
  return notes;
}

function performSection(section,notes,assignId,barTicks,beatTicks) {
  const pulse=new Map(),lastPitch=new Map(),result=[];
  const answers=new Map();
  if (section.type==='bridge') {
    for (const n of notes) {
      if (n.part!=='keys' && n.part!=='violin' && n.part!=='guitar2') continue;
      if (!answers.has(n.part)) answers.set(n.part,new Map());
      const lane=answers.get(n.part);
      lane.set(n.start,Math.min(lane.get(n.start)??beatTicks/4,Math.floor(n.duration/4)));
    }
    for (const lane of answers.values()) {
      let next=section.lengthTicks;
      for (const [at,delay] of [...lane].reverse()) {
        lane.set(at,Math.min(delay,Math.floor((next-at)/2)));
        next=at;
      }
    }
  }
  let finalHarmony=-1;
  for (const n of notes) {
    const [spacing,dynamics,gate]=feel(section.type,n.start/section.lengthTicks,n.start%beatTicks===0,beatTicks);
    const drumVoice=n.part!=='drums' ? null : n.pitch===35 || n.pitch===36 ? 'kick' :
      n.pitch>=37 && n.pitch<=40 ? 'snare' : 'cymbals-and-toms';
    // Keep kick/snare syncopation intact. In the breakdown each voice keeps its own half-time pulse.
    if (spacing && (!(drumVoice==='kick' || drumVoice==='snare') || section.type==='breakdown')) {
      const interval=Math.floor(n.start/spacing)*spacing;
      const lane=drumVoice??n.part;
      const previous=pulse.get(lane);
      if (previous?.interval===interval && previous.attack!==n.start) continue;
      pulse.set(lane,{interval,attack:n.start});
    }
    // In the bridge the upper voices answer the rhythm section. They still release by
    // their written note-off, so the delayed response cannot bleed into a new chord.
    const delay=answers.get(n.part)?.get(n.start)??0;
    const start=section.start+n.start+delay;
    const maxGate=section.type==='breakdown' && n.part!=='drums' ? beatTicks/2 : Infinity;
    const duration=Math.max(1,Math.min(n.duration-delay,maxGate,Math.round(n.duration*(n.part==='drums'?1:gate))));
    const velocity=Math.max(1,Math.min(127,Math.round(n.velocity+dynamics)));
    const key=n.part+'/'+n.pitch, prior=lastPitch.get(key);
    if (prior?.start===start) {
      prior.duration=Math.max(prior.duration,duration);
      prior.velocity=Math.max(prior.velocity,velocity);
      continue;
    }
    if (prior && prior.start+prior.duration>start) prior.duration=start-prior.start;
    const note={...n,id:assignId(n),start,duration,velocity};
    result.push(note);
    lastPitch.set(key,note);
    if (n.part!=='drums') finalHarmony=Math.max(finalHarmony,start);
  }
  // Hold only the last simultaneous voicing, never an earlier part against the final chord.
  const end=section.start+section.lengthTicks;
  if (section.type==='outro' && end-finalHarmony<=barTicks) {
    for (const note of result) if (note.part!=='drums' && note.start===finalHarmony) note.duration=end-note.start;
  }
  return result;
}

function fitBudget(chunks,limit) {
  const notes=chunks.flat();
  if (notes.length<=limit) return notes;
  const anchors=new Set();
  for (const chunk of chunks) {
    const parts=new Set();
    for (const n of chunk) {
      if (!parts.has(n.part)) { parts.add(n.part); anchors.add(n); }
    }
  }
  const total=notes.length-anchors.size,available=Math.max(0,limit-anchors.size);
  let balance=0;
  return notes.filter(n=>{
    if (anchors.has(n)) return true;
    balance+=available;
    if (balance<total) return false;
    balance-=total;
    return true;
  });
}

function arrangeGeneratedSections(arrangement,ids=[],sourcePhrase=arrangement,preserveOrder=false) {
  if (!Array.isArray(ids)) throw Error('Выберите тип части песни.');
  if (!ids.length) return arrangement;
  const selected=ids.map(id=>SECTION_TYPES.find(type=>type.id===id));
  if (selected.includes(undefined)) throw Error('Выберите тип части песни.');
  const types=preserveOrder?selected:SECTION_TYPES.filter(type=>selected.includes(type));
  const barTicks=ticksPerBar(arrangement.timeSignature),beatTicks=ticksPerBeat(arrangement.timeSignature);
  const sections=planSections(types,arrangement.lengthTicks,barTicks,beatTicks);
  const authored=planSections(types,sourcePhrase.lengthTicks,barTicks,beatTicks);
  const source=[...sourcePhrase.notes].sort((a,b)=>a.start-b.start);
  const reserved=new Set(source.map(n=>n.id)), emitted=new Set();
  function assignId(note) {
    let id=note.id;
    if (id==null || emitted.has(id)) {
      do {id=makeNote(note.part,note.pitch,note.start,note.duration,note.velocity).id;} while (reserved.has(id));
      reserved.add(id);
    }
    emitted.add(id);
    return id;
  }
  const phrases=authored.map((sourceSection,i)=>{
    const material=windowNotes(source,sourceSection.start,sourceSection.lengthTicks);
    const repeats=Math.ceil(sections[i].lengthTicks/sourceSection.lengthTicks);
    return {material,repeats,sourceLength:sourceSection.lengthTicks};
  });
  const estimate=phrases.reduce((total,p)=>total+p.material.length*p.repeats,0);
  const chunks=phrases.map(({material,repeats,sourceLength},i)=>{
    if (estimate>MAX_NOTES && repeats>1) {
      // Limit the motif before multiplying it into a long, dense arrangement.
      const motifBudget=Math.floor(material.length*MAX_NOTES/estimate);
      material=fitBudget([material],motifBudget);
    }
    return performSection(sections[i],fitPhrase(material,sourceLength,sections[i]),assignId,barTicks,beatTicks);
  });
  return {...arrangement,notes:fitBudget(chunks,MAX_NOTES),sections};
}

module.exports={arrangeGeneratedSections};
