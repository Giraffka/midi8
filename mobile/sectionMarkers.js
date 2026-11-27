const SECTION_TYPES=[
  {id:'intro',label:'Вступление',midiName:'Intro',defaultBars:4},
  {id:'verse',label:'Куплет',midiName:'Verse',defaultBars:8},
  {id:'chorus',label:'Припев',midiName:'Chorus',defaultBars:8},
  {id:'bridge',label:'Бридж',midiName:'Bridge',defaultBars:4},
  {id:'breakdown',label:'Брейкдаун',midiName:'Breakdown',defaultBars:4},
  {id:'outro',label:'Концовка',midiName:'Outro',defaultBars:4}
];
const byId=new Map(SECTION_TYPES.map(item=>[item.id,item]));
const byName=new Map(SECTION_TYPES.flatMap(item=>[item.midiName,item.label].map(name=>[name.toLowerCase(),item])));

function projectSections(entries,timeline) {
  if (!Array.isArray(entries)) return [];
  const sections=[];
  let end=0;
  for (const entry of entries) {
    const type=byId.get(entry?.type);
    if (!type || !Number.isSafeInteger(entry.start) || entry.start<end || entry.start>=timeline ||
        !Number.isSafeInteger(entry.lengthTicks) || entry.lengthTicks<=0) continue;
    const lengthTicks=Math.min(entry.lengthTicks,timeline-entry.start);
    sections.push({type:type.id,label:type.label,start:entry.start,lengthTicks});
    end=entry.start+lengthTicks;
  }
  return sections;
}

function mergeLayerSections(existing,incoming,lengthTicks) {
  const original=projectSections(existing,lengthTicks);
  const layer=projectSections(incoming,lengthTicks);
  const merged=[];
  let gapStart=0, next=0;
  for (let i=0;i<=original.length;i++) {
    const kept=original[i], gapEnd=kept?.start??lengthTicks;
    while (next<layer.length && layer[next].start<gapEnd) {
      const section=layer[next], end=section.start+section.lengthTicks;
      const from=Math.max(gapStart,section.start), to=Math.min(gapEnd,end);
      if (from<to) merged.push({...section,start:from,lengthTicks:to-from});
      if (end>gapEnd) break; // The same section can continue in the next gap.
      next++;
    }
    if (kept) {
      merged.push(kept);
      gapStart=kept.start+kept.lengthTicks;
    }
  }
  return merged;
}

function midiMarkers(entries,timeline) {
  const sections=projectSections(entries,timeline), markers=[];
  sections.forEach((section,index)=>{
    const name=byId.get(section.type).midiName, end=section.start+section.lengthTicks;
    markers.push({tick:section.start,name});
    if (end<(sections[index+1]?.start??timeline)) markers.push({tick:end,name:'End '+name});
  });
  return markers;
}

function readMarker(name,tick) {
  const value=name.toLowerCase();
  const end=value.startsWith('end ');
  const type=byName.get(end?value.slice(4):value);
  return type?{tick,type,end}:null;
}

function sectionsFromMarkers(markers,timeline) {
  const sections=[];
  let active=null;
  const finish=tick=>{
    if (active && tick>active.tick) sections.push({type:active.type.id,label:active.type.label,
      start:active.tick,lengthTicks:tick-active.tick});
    active=null;
  };
  for (const marker of markers.sort((a,b)=>a.tick-b.tick || Number(b.end)-Number(a.end))) {
    if (marker.end) {if (active?.type.id===marker.type.id) finish(marker.tick);}
    else {finish(marker.tick);active=marker;}
  }
  finish(timeline);
  return sections;
}

module.exports={SECTION_TYPES,projectSections,mergeLayerSections,midiMarkers,readMarker,sectionsFromMarkers};
