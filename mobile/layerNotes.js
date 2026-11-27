const {makeNote,MAX_NOTES}=require('./engine');

// A MIDI note-off acts on the channel and pitch. Keep the existing performance
// intact by adding a unison note only during gaps in that pitch's original part.
function layerNotes(original,layer) {
  const lanes=new Map();
  const laneKey=note=>note.part+'/'+note.pitch;
  for (const note of original) {
    const key=laneKey(note);
    if (!lanes.has(key)) lanes.set(key,[]);
    lanes.get(key).push([note.start,note.start+note.duration]);
  }
  for (const [key,ranges] of lanes) {
    ranges.sort((a,b)=>a[0]-b[0]);
    const merged=[];
    for (const range of ranges) {
      const last=merged[merged.length-1];
      if (last && range[0]<=last[1]) last[1]=Math.max(last[1],range[1]);
      else merged.push(range);
    }
    lanes.set(key,merged);
  }
  const result=original.slice();
  const ids=new Set(original.map(n=>n.id));
  function insert(note,start,end) {
    if (end<=start) return;
    if (result.length>=MAX_NOTES) throw Error('Проект превысил предел в '+MAX_NOTES+' нот.');
    let copy={...note,start,duration:end-start};
    while (ids.has(copy.id)) copy=makeNote(note.part,note.pitch,start,end-start,note.velocity);
    ids.add(copy.id);result.push(copy);
  }
  for (const note of layer) {
    const ranges=lanes.get(laneKey(note))??[];
    const end=note.start+note.duration;
    let start=note.start, low=0, high=ranges.length;
    while (low<high) {
      const mid=Math.floor((low+high)/2);
      if (ranges[mid][1]<=start) low=mid+1; else high=mid;
    }
    for (let i=low;i<ranges.length && ranges[i][0]<end;i++) {
      insert(note,start,ranges[i][0]);
      start=Math.max(start,ranges[i][1]);
    }
    insert(note,start,end);
  }
  return result;
}

module.exports={layerNotes};
