const {Directory, File, Paths} = require('expo-file-system');
const {Platform} = require('react-native');
const {MAX_NOTES, PARTS, makeNote} = require('./engine');
const {normalizeTimeSignature,ticksPerBar,maxProjectTicks} = require('./meter');
const {projectSections} = require('./sectionMarkers');

const partIds = new Set(PARTS.map(part => part.id));
const validId = /^p-[0-9a-z]{1,12}-[0-9a-z]{6,12}-[0-9a-f]{8}$/;
const library = () => new Directory(Paths.document, 'struny-library-v1');
let sequence = 0;

function title(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
    throw Error('Введите название от 1 до 80 символов в одну строку.');
  }
  return name;
}

function snapshotDirectory(id) {
  if (typeof id !== 'string' || !validId.test(id)) throw Error('Неверный идентификатор проекта.');
  return new Directory(library(), id);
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

function listSavedProjects() {
  const root = library();
  if (!root.exists) return [];
  const saved = [];
  for (const entry of root.list()) {
    if (!(entry instanceof Directory) || !validId.test(entry.name)) continue;
    try {
      const meta=JSON.parse(new File(entry,'metadata.json').textSync());
      if (meta.version===1 && meta.id===entry.name && Number.isSafeInteger(meta.savedAt) &&
          typeof meta.hasOriginal==='boolean' && title(meta.name)===meta.name) saved.push(meta);
    } catch {
      // A damaged entry must not keep the other snapshots out of the library.
    }
  }
  return saved.sort((a,b)=>b.savedAt-a.savedAt || b.id.localeCompare(a.id));
}

async function saveProjectSnapshot({name,project,originalBytes,originalName}) {
  const displayName=title(name);
  const data=projectData(project);
  let bytes=null;
  if (originalBytes!=null) {
    if (originalBytes instanceof Uint8Array) bytes=new Uint8Array(originalBytes);
    else if (originalBytes instanceof ArrayBuffer) bytes=new Uint8Array(originalBytes.slice(0));
    if (!bytes?.length) throw Error('Не удалось прочитать исходный MIDI-файл.');
  }
  const root=library();
  root.create({idempotent:true,intermediates:true});
  const savedAt=Date.now();
  let id, staging;
  do {
    const random=Math.floor(Math.random()*0x100000000).toString(16).padStart(8,'0');
    id='p-'+savedAt.toString(36)+'-'+(++sequence).toString(36).padStart(6,'0')+'-'+random;
    staging=new Directory(root,'.pending-'+id);
  } while (staging.exists || new Directory(root,id).exists);
  const filename=typeof originalName==='string' ? originalName.split(/[\\/]/).pop().trim() : '';
  const meta={version:1,id,name:displayName,savedAt,hasOriginal:bytes!==null,
    originalName:bytes ? (filename && !/[\x00-\x1f\x7f]/.test(filename) ? filename : 'original.mid') : null,
    genre:data.genre,key:data.key,mode:data.mode,bpm:data.bpm,bars:data.bars,
    lengthTicks:data.lengthTicks,noteCount:data.notes.length,...(data.timeSignature?{timeSignature:data.timeSignature}:{})};
  staging.create();
  try {
    await new File(staging,'project.json').write(JSON.stringify({version:1,project:data}));
    if (bytes) await new File(staging,'original.mid').write(bytes);
    await new File(staging,'metadata.json').write(JSON.stringify(meta));
    // SDK 58's Directory.rename copies on Android 7; the local legacy move uses renameTo there.
    if (Platform.OS==='android' && Number(Platform.Version)<26) {
      await require('expo-file-system/legacy').moveAsync({from:staging.uri,to:new Directory(root,id).uri});
    } else {
      staging.rename(id);
    }
    return meta;
  } catch (error) {
    try {
      const partial=new Directory(root,'.pending-'+id);
      if (partial.exists) partial.delete();
    } catch {}
    throw error;
  }
}

async function loadProjectSnapshot(id) {
  const file=new File(snapshotDirectory(id),'project.json');
  if (!file.exists) throw Error('Сохранённый проект не найден.');
  let saved;
  try { saved=JSON.parse(await file.text()); }
  catch { throw Error('Не удалось прочитать сохранённый проект.'); }
  if (saved?.version!==1) throw Error('Неподдерживаемый формат сохранённого проекта.');
  return projectData(saved.project);
}

function originalMidiFile(id) {
  const file=new File(snapshotDirectory(id),'original.mid');
  return file.exists ? file : null;
}

module.exports={listSavedProjects,saveProjectSnapshot,loadProjectSnapshot,originalMidiFile};
