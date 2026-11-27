const {normalizeTimeSignature,ticksPerBar,ticksPerBeat}=require('./meter');

function rollGrid(signature) {
  const meter=normalizeTimeSignature(signature);
  const beatTicks=ticksPerBeat(meter), stepTicks=beatTicks/4;
  const {numerator,denominator}=meter;
  return {barTicks:ticksPerBar(meter),beatTicks,stepTicks,
    beats:Array.from({length:numerator},(_,i)=>i+1),
    columns:Array.from({length:numerator*4},(_,i)=>i),
    lengths:[[stepTicks,'1/'+(4*denominator)],[stepTicks*2,'1/'+(2*denominator)],
      [beatTicks,'1/'+denominator],[beatTicks*2,denominator%2===0?'1/'+(denominator/2):'2/'+denominator]]};
}

// The horizontal list displays one full measure per viewport. Keep this conversion
// shared by the ruler, note insertion and dragging a note across a bar line.
function rollTickAt(x,scrollX,width,barTicks) {
  return (x+scrollX)*barTicks/width;
}

// MIDI intervals are half-open. A sustained note can belong to several visible bars.
function indexNotesByPitch(notes) {
  const index = new Map();
  for (const note of notes) {
    let lane = index.get(note.pitch);
    if (!lane) {
      lane = {notes: [], ends: []};
      index.set(note.pitch, lane);
    }
    lane.notes.push(note);
  }
  for (const lane of index.values()) {
    lane.notes.sort((left, right) => left.start - right.start);
    let latestEnd = 0;
    for (const note of lane.notes) {
      latestEnd = Math.max(latestEnd, note.start + note.duration);
      lane.ends.push(latestEnd);
    }
  }
  return index;
}

function notesInRange(index, pitch, start, end) {
  const lane = index.get(pitch);
  if (!lane) return [];
  let low = 0, high = lane.ends.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (lane.ends[middle] <= start) low = middle + 1;
    else high = middle;
  }
  const result = [];
  for (let i = low; i < lane.notes.length && lane.notes[i].start < end; i++) {
    const note = lane.notes[i];
    if (note.start + note.duration > start) result.push(note);
  }
  return result;
}

module.exports = {rollGrid, rollTickAt, indexNotesByPitch, notesInRange};
