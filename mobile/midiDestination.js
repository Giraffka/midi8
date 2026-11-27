const {Directory, File, FileMode, Paths} = require('expo-file-system');
const SecureStore = require('expo-secure-store');
const Sharing = require('expo-sharing');
const {Platform} = require('react-native');

const setting = 'midi8.export-directory.v1';
const inaccessible = 'В выбранную папку нельзя записать файл. Выберите другую папку.';
let sessionUri = null;
let unavailableUri = null;

function canRead(uri) {
  try { return new Directory(uri).exists; }
  catch { return false; }
}

async function getMidiDestination() {
  const value = await SecureStore.getItemAsync(setting);
  if (!value) return null;
  let saved;
  try { saved = JSON.parse(value); } catch { return null; }
  if (typeof saved?.name !== 'string' || typeof saved.uri !== 'string' ||
      !(Platform.OS === 'ios' ? /^file:\/\// : /^content:\/\//).test(saved.uri)) return null;
  const {name, uri} = saved;
  // Expo Go on iOS grants access for the current session and exposes no persistent bookmark.
  const needsConfirmation = unavailableUri === uri || (Platform.OS === 'ios' && sessionUri !== uri) || !canRead(uri);
  return {name, uri, needsConfirmation};
}

async function pickFolder(previousUri) {
  try {
    const directory = await Directory.pickDirectoryAsync(previousUri);
    if (!directory.exists) throw Error(inaccessible);
    return directory;
  } catch (error) {
    if (/cancel/i.test(error.code || '') || /cancel(?:l)?ed/i.test(error.message || '')) return null;
    throw error;
  }
}

function folderName(directory) {
  if (Platform.OS === 'android' && directory.uri.startsWith('content://com.android.externalstorage.documents/')) {
    return directory.name.replace(/^[^:]+:/, '') || directory.name;
  }
  return directory.name;
}

async function chooseMidiDestination() {
  const previous = await getMidiDestination();
  const directory = await pickFolder(previous?.uri);
  if (!directory) return null;
  const saved = {uri:directory.uri, name:folderName(directory)};
  await SecureStore.setItemAsync(setting, JSON.stringify(saved));
  sessionUri = saved.uri;
  unavailableUri = null;
  return {...saved, needsConfirmation:false};
}

async function clearMidiDestination() {
  await SecureStore.deleteItemAsync(setting);
  unavailableUri = null;
  sessionUri = null;
}

function availableName(names, filename) {
  const taken = new Set(names.map(name => name.normalize('NFC').toLowerCase()));
  let candidate = filename;
  for (let suffix = 2; taken.has(candidate.normalize('NFC').toLowerCase()); suffix++) {
    candidate = filename.slice(0, -4) + ' (' + suffix + ').mid';
  }
  return candidate;
}

function isPermissionError(error) {
  return /permission|denied|not permitted|read.only|securityexception|no such file or directory|file could not be created/i.test(
    (error.code || '') + ' ' + (error.message || '')
  );
}

function storageError(error) {
  if (/ENOSPC|no space|disk.*full|out of space|Code=640/i.test((error.code || '') + ' ' + (error.message || ''))) {
    return Error('Недостаточно места для сохранения MIDI.');
  }
  return Error('Не удалось сохранить MIDI в выбранной папке.');
}

async function shareMidi(filename, bytes, shareOptions) {
  const directory = new Directory(Paths.cache, 'midi8-share-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  directory.create();
  try {
    const file = new File(directory, filename);
    await file.write(bytes);
    await Sharing.shareAsync(file.uri, shareOptions);
  } finally {
    // Android recipients may open the cache URI after their chooser has closed.
    if (Platform.OS === 'ios') {
      try { directory.delete(); } catch {}
    }
  }
  return null;
}

async function writeFolder(directory, filename, bytes) {
  const externalStorage = directory.uri.startsWith('content://com.android.externalstorage.documents/');
  const names = directory.list().map(item => externalStorage ? item.name.replace(/^[^:]+:/, '') : item.name);
  let candidate = availableName(names, filename);
  if (Platform.OS === 'android') {
    // createDocument always creates a new document. Use the returned URI even for opaque cloud IDs.
    // Android's MIME map assigns .mid to audio/sp-midi and .rtx to audio/midi.
    const file = directory.createFile(candidate, 'audio/sp-midi');
    try {
      const handle = file.open(FileMode.WriteOnly);
      try { await handle.writeBytes(bytes); }
      finally { handle.close(); }
    } catch (error) {
      try { if (file.exists) file.delete(); } catch {}
      throw error;
    }
    return {filename:/\.midi?$/i.test(file.name) ? file.name.replace(/^[^:]+:/, '') : null};
  }

  // FileManager copies with exclusive creation, including when another app races our directory listing.
  const staged = new File(Paths.cache, 'midi8-export-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.mid');
  staged.create();
  try {
    await staged.write(bytes);
    while (true) {
      const target = new File(directory, candidate);
      try {
        await staged.copy(target, {overwrite:false});
        return {filename:candidate};
      } catch (error) {
        if (!target.exists || !/already exists|file exists|EEXIST|Code=516|ERR_FILE_ALREADY_EXISTS/i.test(
          (error.code || '') + ' ' + (error.message || '')
        )) throw error;
        names.push(candidate);
        candidate = availableName(names, filename);
      }
    }
  } finally {
    try { staged.delete(); } catch {}
  }
}

async function exportMidiBytes({filename, bytes, shareOptions, share = false}) {
  if (share) return shareMidi(filename, bytes, shareOptions);
  const saved = await getMidiDestination();
  if (!saved && Platform.OS === 'ios') return shareMidi(filename, bytes, shareOptions);
  let directory;
  const reuse = saved && !saved.needsConfirmation;
  if (reuse) directory = new Directory(saved.uri);
  else if (saved) {
    const confirmed = await chooseMidiDestination();
    if (!confirmed) return null;
    directory = new Directory(confirmed.uri);
  } else {
    directory = await pickFolder();
    if (!directory) return null;
  }
  try {
    return await writeFolder(directory, filename, bytes);
  } catch (error) {
    if (!isPermissionError(error) && canRead(directory.uri)) throw storageError(error);
    if (saved) unavailableUri = directory.uri;
    if (!reuse) throw Error(inaccessible);
    const replacement = await chooseMidiDestination();
    if (!replacement) return null;
    try { return await writeFolder(new Directory(replacement.uri), filename, bytes); }
    catch (retryError) {
      if (!isPermissionError(retryError) && canRead(replacement.uri)) throw storageError(retryError);
      unavailableUri = replacement.uri;
      throw Error(inaccessible);
    }
  }
}

module.exports = {getMidiDestination, chooseMidiDestination, clearMidiDestination, exportMidiBytes};
