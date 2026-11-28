import {call} from '../bridge';
import {fromBase64, toBase64} from './filesystem';
import {title, validId, projectData, snapshotMetadata, isSnapshotMetadata} from '../../../mobile/projectLibraryFormat';

let sequence = 0;
function checked(id) {
  if (!validId.test(id)) throw new Error('Неверный идентификатор проекта.');
  return id;
}
export async function listSavedProjects() {
  const snapshots = await call('library.list');
  return snapshots.filter(meta => {
    try { return isSnapshotMetadata(meta, meta.id); } catch { return false; }
  }).sort((a,b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id));
}
export async function saveProjectSnapshot({name, project, originalBytes, originalName}) {
  const displayName = title(name);
  const data = projectData(project);
  const savedAt = Date.now();
  const random = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0');
  const id = 'p-' + savedAt.toString(36) + '-' + (++sequence).toString(36).padStart(6,'0') + '-' + random;
  const hasOriginal = originalBytes != null;
  if (hasOriginal && !originalBytes.byteLength) throw new Error('Исходный файл недоступен.');
  const meta = snapshotMetadata({id, displayName, data, originalName, hasOriginal, savedAt});
  await call('library.save', {meta, project:JSON.stringify({version:1,project:data}),
    ...(hasOriginal ? {original:toBase64(originalBytes)} : {})});
  return meta;
}
export async function loadProjectSnapshot(id) {
  const saved = JSON.parse(await call('library.load', {id:checked(id)}));
  if (saved.version !== 1) throw new Error('Неподдерживаемый формат сохранённого проекта.');
  return projectData(saved.project);
}
export async function originalMidiFile(id) {
  const original = await call('library.original', {id:checked(id)});
  return original ? {bytes:async () => fromBase64(original)} : null;
}
