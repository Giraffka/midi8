// The system panel grants access to the selected MIDI file. Only its contents
// and name enter the editor, so file:// URLs never grant arbitrary disk access.
let selection;
let serial = 0;
export function pickedFile(asset) {
  const uri = 'midi8-import:' + ++serial;
  selection = {uri, data:asset.base64, size:asset.size};
  return {uri, name:asset.name, size:asset.size};
}

export class File {
  constructor(uri) {
    this.asset = selection?.uri === uri ? selection : null;
  }
  get exists() { return !!this.asset; }
  get size() { return this.asset?.size || 0; }
  async bytes() {
    if (!this.asset) throw new Error('Исходный файл недоступен.');
    return fromBase64(this.asset.data);
  }
}
export const Paths = {document:'midi8:document'};

export function fromBase64(encoded) {
  const text = atob(encoded);
  return Uint8Array.from(text, char => char.charCodeAt(0));
}
export function toBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}
