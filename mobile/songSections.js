const {MAX_BARS, MAX_NOTES, PARTS, makeNote}=require('./engine');
const {SECTION_TYPES,projectSections}=require('./sectionMarkers');
const partIds=new Set(PARTS.map(part=>part.id));
const {ticksPerBar,ticksPerBeat,maxProjectTicks}=require('./meter');
const noteLimitError='В проекте недостаточно места для нот новой части.';
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

function readMotif(project,sourceEnd,markers,barTicks) {
  // Later additions use the original motif again. Keep a newly edited instrument
  // available even when its only notes are in a previously appended section.
  // Markers can begin halfway through a bar. Test exact ticks, including gaps.
  const isOriginal=note=>{
    let low=0,high=markers.length;
    while (low<high) {
      const middle=Math.floor((low+high)/2);
      if (markers[middle].start<=note.start) low=middle+1;
      else high=middle;
    }
    const previous=markers[low-1];
    return !previous || note.start>=previous.start+previous.lengthTicks;
  };
  const originalParts=new Set(project.notes.filter(isOriginal).map(note=>note.part));
  const lanes=new Map(),barsUsed=new Set();
  for (const note of project.notes) {
    const {part,pitch,start,duration,velocity}=note;
    if (!partIds.has(part) || !Number.isInteger(pitch) || pitch<0 || pitch>127 ||
        !Number.isInteger(velocity) || velocity<1 || velocity>127 || !Number.isInteger(start) ||
        start<0 || !Number.isInteger(duration) || duration<1 || start+duration>sourceEnd) {
      throw Error('Проект содержит некорректную MIDI-ноту.');
    }
    const original=isOriginal(note);
    if (!original && originalParts.has(part)) continue;
    const bar=Math.floor(start/barTicks),at=start%barTicks;
    if (original || !originalParts.size) barsUsed.add(bar);
    if (!lanes.has(part)) lanes.set(part,new Map());
    const lane=lanes.get(part);
    if (!lane.has(bar)) lane.set(bar,new Map());
    const attacks=lane.get(bar);
    if (!attacks.has(at)) attacks.set(at,[]);
    attacks.get(at).push(note);
  }
  const bars=[...barsUsed].sort((a,b)=>a-b).slice(0,4);
  const parts=['keys','bass','drums','violin','guitar1','guitar2'].filter(part=>lanes.has(part));
  const motifs=new Map();
  for (const part of parts) {
    const lane=lanes.get(part);
    const sorted=[...lane.keys()].sort((a,b)=>a-b);
    const phrase=bars.map((bar,i)=>{
      // Keep harmony aligned when this part appears in the source bar. If a part
      // enters later in the recording, borrow from its own first phrase.
      const attacks=lane.get(bar) ?? lane.get(sorted[i%sorted.length]);
      return [...attacks].sort((a,b)=>a[0]-b[0]).map(([at,notes])=>({at,notes}));
    });
    motifs.set(part,phrase);
  }
  return {parts,motifs,bars:bars.length};
}

function groupAt(groups,at) {
  let group=groups[0];
  for (const next of groups) {
    if (next.at>at) break;
    group=next;
  }
  return group;
}

function rhythm(kind,groups,bar,bars,barTicks,beatTicks) {
  const stepTicks=beatTicks/4;
  if (kind==='verse') return groups;
  if (kind==='chorus') {
    const attacks=[...groups];
    for (const at of [0,2*beatTicks].filter(at=>at<barTicks)) {
      if (!groups.some(group=>Math.abs(group.at-at)<stepTicks)) {
        attacks.push({at,notes:groupAt(groups,at).notes});
      }
    }
    return attacks.sort((a,b)=>a.at-b.at);
  }
  let pulses;
  if (kind==='intro') pulses=bar<bars/2 ? [0,2*beatTicks] : [0,beatTicks,2*beatTicks,3*beatTicks];
  if (kind==='bridge') pulses=[bar%2 ? beatTicks/2 : 0, beatTicks+beatTicks/2, 3*beatTicks];
  if (kind==='breakdown') pulses=bar%2 ? [0,2*beatTicks,3*beatTicks+beatTicks/2] : [0,2*beatTicks];
  if (kind==='outro') pulses=bar===bars-1 ? [0] : [0,2*beatTicks];
  return [...new Set(pulses.map(Math.round).filter(at=>at<barTicks))].map(at=>({at,notes:groupAt(groups,at).notes}));
}

function dynamics(kind,bar,bars) {
  const progress=bar/Math.max(1,bars-1);
  switch (kind) {
    case 'intro': return Math.round(-23+17*progress);
    case 'verse': return -6;
    case 'chorus': return 10;
    case 'bridge': return -10;
    case 'breakdown': return 7;
    case 'outro': return Math.round(-5-17*progress);
  }
}

function cadenceBar(project,motif) {
  // Imported projects may carry a placeholder key. Their own opening voicing
  // makes a better final chord than guessing a tonic from project metadata.
  if (project.genre==='imported') return 0;
  const anchor=['bass','guitar1','keys','guitar2','violin'].find(part=>motif.motifs.has(part));
  if (!anchor) return 0;
  const found=motif.motifs.get(anchor).findIndex(groups=>groups[0].notes.some(note=>note.pitch%12===project.key));
  return Math.max(0,found);
}

function appendSongSection(project,kind,bars,position='end') {
  const section=SECTION_TYPES.find(option=>option.id===kind);
  if (!section) throw Error('Выберите тип части песни.');
  const count=bars===undefined ? section.defaultBars : bars;
  if (!Number.isSafeInteger(count) || count<1 || count>MAX_BARS) throw Error('Выберите длину части в тактах.');
  if (!Array.isArray(project?.notes) || !project.notes.length) throw Error('Сначала добавьте в проект ноты.');
  if (project.notes.length>=MAX_NOTES) throw Error(noteLimitError);
  const barTicks=ticksPerBar(project.timeSignature), beatTicks=ticksPerBeat(project.timeSignature);
  const stepTicks=beatTicks/4;
  const lastEnd=project.notes.reduce((end,note)=>Math.max(end,note?.start+note?.duration),0);
  const sourceEnd=project.lengthTicks ?? Math.max(lastEnd,(project.bars??1)*barTicks);
  const length=count*barTicks,end=sourceEnd+length;
  if (!Number.isSafeInteger(sourceEnd) || !Number.isFinite(lastEnd) || sourceEnd<lastEnd || sourceEnd<1) throw Error('Некорректная длительность MIDI-проекта.');
  let start;
  if (position==='end') start=sourceEnd;
  else if (position==='start') start=0;
  else if (Number.isSafeInteger(position?.beforeBar) && position.beforeBar>=1 && position.beforeBar<=Math.ceil(sourceEnd/barTicks)) {
    start=(position.beforeBar-1)*barTicks;
  } else throw Error('Выберите место для части песни.');
  if (end>maxProjectTicks(project.timeSignature)) throw Error('Эта часть превысит максимальную длину проекта.');

  const previous=projectSections(project.sections,sourceEnd);
  const motif=readMotif(project,sourceEnd,previous,barTicks);
  const home=cadenceBar(project,motif);
  const additions=[];
  const ids=new Set(project.notes.map(note=>note.id));
  function uniqueNote(part,pitch,at,duration,velocity) {
    let note;
    do {note=makeNote(part,pitch,at,duration,clamp(velocity,1,127));} while (ids.has(note.id));
    ids.add(note.id);
    return note;
  }

  const before=[],after=[];
  for (const note of project.notes) {
    const noteEnd=note.start+note.duration;
    if (note.start>=start) after.push({...note,start:note.start+length});
    else if (noteEnd<=start) before.push(note);
    else {
      before.push({...note,duration:start-note.start});
      // Restore a pitched sustain after the inserted bars. A drum hit has only
      // one attack, so its gate ends here without retriggering it after the gap.
      if (note.part!=='drums') after.push(uniqueNote(note.part,note.pitch,start+length,noteEnd-start,note.velocity));
    }
  }
  const originalNotes=before.length+after.length;
  function add(part,pitch,at,duration,velocity) {
    if (originalNotes+additions.length>=MAX_NOTES) throw Error(noteLimitError);
    additions.push(uniqueNote(part,pitch,at,duration,velocity));
  }

  for (let bar=0;bar<count;bar++) {
    const ending=kind==='outro' && bar===count-1;
    const source=ending ? home : (kind==='bridge' ? bar+2 : bar)%motif.bars;
    const base=start+bar*barTicks;
    const velocityOffset=dynamics(kind,bar,count);
    for (const [index,part] of motif.parts.entries()) {
      if (kind==='intro' && bar<Math.round((count-1)*0.65*index/motif.parts.length)) continue;
      const groups=motif.motifs.get(part)[source];
      const attacks=rhythm(kind,groups,bar,count,barTicks,beatTicks);
      for (const [i,group] of attacks.entries()) {
        const at=group.at;
        const room=(attacks[i+1]?.at ?? barTicks)-at;
        const strength=velocityOffset+(kind==='chorus' && at%beatTicks===0 ? 3 : 0);
        const pitches=new Set();
        let highest=-1,lowest=128;
        for (const note of group.notes) {
          highest=Math.max(highest,note.pitch);
          lowest=Math.min(lowest,note.pitch);
        }
        for (const note of group.notes) {
          let pitch=note.pitch,duration=Math.min(note.duration,room);
          if (part!=='drums') {
            if (ending) duration=Math.max(1,Math.round(barTicks-beatTicks/2));
            else if (kind==='bridge') duration=Math.max(1,room-Math.round(stepTicks/4));
            else if (kind==='breakdown') duration=Math.min(duration,Math.max(1,Math.round(stepTicks)));
            else if (kind==='intro') duration=Math.min(room,Math.max(duration,Math.round(beatTicks/2)));
            if (kind==='bridge' && part==='keys' && lowest!==highest && pitch===lowest && pitch<=115) pitch+=12;
            if (kind==='chorus' && part==='violin' && pitch<=84 && bar%2===1) pitch+=12;
          }
          if (pitches.has(pitch)) continue;
          pitches.add(pitch);
          add(part,pitch,base+at,duration,note.velocity+strength);
          if (kind==='chorus' && part==='keys' && pitch===highest && pitch<=103 &&
              (at===0 || at===2*beatTicks)) add(part,pitch+12,base+at,duration,note.velocity+strength-8);
        }
      }
    }
  }
  const marker={type:kind,label:section.label,start,lengthTicks:length};
  const notes=before.concat(additions,after);
  const sections=[marker];
  for (const item of previous) {
    const itemEnd=item.start+item.lengthTicks;
    if (item.start>=start) sections.push({...item,start:item.start+length});
    else if (itemEnd<=start) sections.push(item);
    else sections.push({...item,lengthTicks:start-item.start},
      {...item,start:start+length,lengthTicks:itemEnd-start});
  }
  sections.sort((a,b)=>a.start-b.start);
  return {...project,notes,lengthTicks:end,bars:Math.ceil(end/barTicks),sections};
}

module.exports={SECTION_TYPES,appendSongSection};
