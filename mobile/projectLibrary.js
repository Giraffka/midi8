const {Directory, File, Paths} = require('expo-file-system');
const {Platform} = require('react-native');
const {validId,title,projectData,snapshotMetadata,isSnapshotMetadata} = require('./projectLibraryFormat');
const library = () => new Directory(Paths.document, 'struny-library-v1');
let sequence = 0;

function snapshotDirectory(id) {
  if (typeof id !== 'string' || !validId.test(id)) throw Error('Неверный идентификатор проекта.');
  return new Directory(library(), id);
}

function listSavedProjects() {
  const root = library();
  if (!root.exists) return [];
  const saved = [];
  for (const entry of root.list()) {
    if (!(entry instanceof Directory) || !validId.test(entry.name)) continue;
    try {
      const meta=JSON.parse(new File(entry,'metadata.json').textSync());
      if (isSnapshotMetadata(meta,entry.name)) saved.push(meta);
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
  const meta=snapshotMetadata({id,displayName,data,originalName,hasOriginal:bytes!==null,savedAt});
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
