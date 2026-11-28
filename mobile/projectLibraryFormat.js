const {MAX_NOTES, PARTS, makeNote} = require('./engine');
const {normalizeTimeSignature,ticksPerBar,maxProjectTicks} = require('./meter');
const {projectSections} = require('./sectionMarkers');

const partIds = new Set(PARTS.map(part => part.id));
const validId = /^p-[0-9a-z]{1,12}-[0-9a-z]{6,12}-[0-9a-f]{8}$/;

function title(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
    throw Error('Введите название от 1 до 80 символов в одну строку.');
  }
  return name;
}

function range(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function projectData(project) {
  const meter=normalizeTimeSignature(project?.timeSignature);
  if (!project || typeof project.genre !== 'string' || !project.genre.trim() ||
      !range(project.key,0,11) || !['minor','major'].includes(project.mode) || !range(project.bpm,4,999) ||
      !range(project.lengthTicks,1,maxProjectTicks(meter)) || !Array.isArray(project.notes) ||
      project.notes.length>MAX_NOTES) throw Error('Некорректные параметры проекта.');
  const {genre,key,mode,bpm,lengthTicks} = project;
  const ids = new Set();
  const notes = project.notes.map(note => {
    if (!note || !partIds.has(note.part) || !range(note.pitch,0,127) || !range(note.velocity,1,127) ||
        !range(note.start,0,lengthTicks-1) || !range(note.duration,1,lengthTicks-note.start)) {
      throw Error('Проект содержит некорректную MIDI-ноту.');
    }
    const {part,pitch,start,duration,velocity} = note;
    let id = note.id;
    if ((!Number.isSafeInteger(id) && typeof id!=='string') || ids.has(id)) {
      do { id=makeNote(part,pitch,start,duration,velocity).id; } while (ids.has(id));
    }
    ids.add(id);
    return {id,part,pitch,start,duration,velocity};
  });
  const sections=projectSections(project.sections,lengthTicks);
  return {genre,key,mode,bpm,lengthTicks,bars:Math.ceil(lengthTicks/ticksPerBar(meter)),notes,
    ...(project.timeSignature?{timeSignature:meter}:{}),...(sections.length?{sections}:{})};
}

function snapshotMetadata({id,displayName,data,originalName,hasOriginal,savedAt}) {
  const filename=typeof originalName==='string' ? originalName.split(/[\\/]/).pop().trim() : '';
  return {version:1,id,name:displayName,savedAt,hasOriginal,
    originalName:hasOriginal ? (filename && !/[\x00-\x1f\x7f]/.test(filename) ? filename : 'original.mid') : null,
    genre:data.genre,key:data.key,mode:data.mode,bpm:data.bpm,bars:data.bars,
    lengthTicks:data.lengthTicks,noteCount:data.notes.length,...(data.timeSignature?{timeSignature:data.timeSignature}:{})};
}

function isSnapshotMetadata(meta,id) {
  return meta?.version===1 && meta.id===id && validId.test(id) && Number.isSafeInteger(meta.savedAt) &&
    typeof meta.hasOriginal==='boolean' && title(meta.name)===meta.name;
}

module.exports={validId,title,projectData,snapshotMetadata,isSnapshotMetadata};
