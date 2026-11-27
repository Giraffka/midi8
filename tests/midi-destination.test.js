const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {Module} = require('node:module');
const {encodeMidi} = require('../mobile/engine');

const first = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
const second = 'content://com.android.externalstorage.documents/tree/primary%3AExports';
const iosFolder = 'file:///iCloud/Music';
const midi = encodeMidi([{part:'bass',pitch:42,start:0,duration:480,velocity:99}],111,1920);
// The original contains a sequencer-specific event that disappears if reconstructed from notes.
const original = Uint8Array.of(77,84,104,100,0,0,0,6,0,0,0,1,1,224,
  77,84,114,107,0,0,0,10,0,255,127,2,42,7,0,255,47,0);

function device(os) {
  const files = new Map(), dirs = new Set([first,second,iosFolder]), readOnly = new Set();
  const preferences = new Map(), picks = [], initialUris = [], shares = [];
  class Entry {
    constructor(root, name) {
      const uri = root.uri ?? root;
      this.uri = name ? uri + '/' + name : uri;
    }
    get name() { return decodeURIComponent(this.uri.split('/').at(-1)); }
  }
  class File extends Entry {
    get exists() { return files.has(this.uri); }
    create() { assert.ok(!this.exists); files.set(this.uri,null); }
    async write(bytes) { files.set(this.uri,Array.from(bytes)); }
    async copy(to,options) {
      assert.equal(options.overwrite,false);
      if (to.exists) throw Error('File already exists');
      files.set(to.uri,files.get(this.uri));
    }
    open(mode) {
      assert.equal(mode,'w');
      return {writeBytes:bytes=>this.write(bytes),close(){}};
    }
    delete() { files.delete(this.uri); }
  }
  class Directory extends Entry {
    get exists() { return dirs.has(this.uri); }
    create() { dirs.add(this.uri); }
    list() {
      assert.ok(this.exists);
      return [...files.keys()].filter(uri=>uri.startsWith(this.uri+'/')).map(uri=>new File(uri));
    }
    delete() {
      for (const child of this.list()) child.delete();
      dirs.delete(this.uri);
    }
    createFile(name,type) {
      assert.equal(type,'audio/sp-midi', 'Android DocumentsProvider otherwise appends .rtx');
      if (readOnly.has(this.uri)) throw Error('Missing WRITE permission');
      const file=new File(this,name);
      file.create();
      return file;
    }
    static async pickDirectoryAsync(initialUri) {
      initialUris.push(initialUri);
      assert.ok(picks.length, 'unexpected picker');
      const uri = picks.shift();
      if (!uri) throw Object.assign(Error('cancelled by the user'),{code:'ERR_FILE_PICKING_CANCELLED'});
      return new Directory(uri);
    }
  }
  const native = {
    'react-native':{Platform:{OS:os}},
    'expo-secure-store':{
      getItemAsync:async key=>preferences.get(key),setItemAsync:async (key,v)=>preferences.set(key,v),
      deleteItemAsync:async key=>preferences.delete(key)
    },
    'expo-file-system':{File, Directory, FileMode:{WriteOnly:'w'}, Paths:{cache:'file:///cache'}},
    'expo-sharing':{shareAsync:async (uri,options)=>shares.push({uri,options,bytes:files.get(uri)})}
  };
  function start() {
    const filename=require.resolve('../mobile/midiDestination');
    const loaded=new Module(filename);
    loaded.require=id=>native[id];
    loaded._compile(fs.readFileSync(filename,'utf8'),filename);
    return loaded.exports;
  }
  return {start,files,picks,initialUris,dirs,shares,readOnly};
}

test('Android remembers the folder after restart and saves both sets of bytes under distinct names',async()=>{
  const d=device('android');
  const api=d.start();
  d.picks.push(first);
  assert.equal((await api.chooseMidiDestination()).name,'Music');
  const restart=d.start();
  assert.equal((await restart.getMidiDestination()).needsConfirmation,false);
  const filename='Groove.mid';
  await restart.exportMidiBytes({filename,bytes:midi});
  assert.deepEqual(await restart.exportMidiBytes({filename,bytes:original}),{filename:'Groove (2).mid'});
  assert.deepEqual(d.files.get(first+'/Groove.mid'),Array.from(midi));
  assert.deepEqual(d.files.get(first+'/Groove (2).mid'),Array.from(original));
  assert.equal(d.initialUris.length,1);
});

test('cancelled changes preserve the original preference; a revoked grant can be replaced without overwriting',async()=>{
  const d=device('android'), api=d.start();
  d.picks.push(first,null);
  await api.chooseMidiDestination();
  assert.equal(await api.chooseMidiDestination(),null);
  assert.equal((await api.getMidiDestination()).uri,first);
  d.dirs.delete(first);
  assert.equal((await api.getMidiDestination()).needsConfirmation,true);
  d.picks.push(null);
  assert.equal(await api.exportMidiBytes({filename:'a.mid',bytes:midi}),null);
  assert.equal(d.files.size,0);
  d.picks.push(second);
  await api.exportMidiBytes({filename:'a.mid',bytes:midi});
  assert.deepEqual(d.files.get(second+'/a.mid'),Array.from(midi));
  assert.equal(d.initialUris.at(-1),first);
  // Rights can also change between the read check and the first native write.
  d.dirs.add(first); d.readOnly.add(second); d.picks.push(first);
  await api.exportMidiBytes({filename:'a.mid',bytes:original});
  assert.deepEqual(d.files.get(first+'/a.mid'),Array.from(original));
  assert.deepEqual(d.files.get(second+'/a.mid'),Array.from(midi));
});

test('iOS reuses the access grant only for the current session and preselects its previous folder on restart',async()=>{
  const d=device('ios'), api=d.start();
  d.picks.push(iosFolder);
  await api.chooseMidiDestination();
  await api.exportMidiBytes({filename:'Piece.mid',bytes:midi});
  assert.equal(d.initialUris.length,1);
  const restart=d.start();
  assert.equal((await restart.getMidiDestination()).needsConfirmation,true);
  d.picks.push(null,iosFolder);
  assert.equal(await restart.exportMidiBytes({filename:'Piece.mid',bytes:original}),null);
  await restart.exportMidiBytes({filename:'Piece.mid',bytes:original});
  assert.deepEqual(d.files.get(iosFolder+'/Piece (2).mid'),Array.from(original));
  assert.deepEqual(d.files.get(iosFolder+'/Piece.mid'),Array.from(midi));
  assert.equal(d.initialUris.at(-1),iosFolder);
  assert.equal((await restart.getMidiDestination()).needsConfirmation,false);
  assert.equal(d.files.size,2);
});

test('after clearing the preference Android asks once per export; iOS invokes the system share sheet',async()=>{
  const d=device('android'), api=d.start(), packet={filename:'Theme.mid',bytes:midi,shareOptions:{mimeType:'audio/midi'}};
  d.picks.push(first,second);
  await api.chooseMidiDestination();
  await api.clearMidiDestination();
  await api.exportMidiBytes(packet);
  assert.equal(await api.getMidiDestination(),null);
  assert.deepEqual(d.files.get(second+'/Theme.mid'),Array.from(midi));
  const i=device('ios'), ios=i.start();
  await ios.exportMidiBytes(packet);
  assert.equal(i.shares.length,1);
  assert.deepEqual(i.shares[0].bytes,Array.from(midi));
  assert.ok(i.shares[0].uri.endsWith('/Theme.mid'));
  assert.equal(i.files.size,0);
  assert.deepEqual(i.shares[0].options,packet.shareOptions);
});
