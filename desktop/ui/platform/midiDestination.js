import {call} from '../bridge';
import {toBase64} from './filesystem';

export const getMidiDestination = () => call('midi.folder');
export const chooseMidiDestination = () => call('midi.chooseFolder');
export const clearMidiDestination = () => call('midi.clearFolder');
export const exportMidiBytes = ({filename,bytes,share=false}) =>
  call(share ? 'midi.share' : 'midi.export', {filename, base64:toBase64(bytes)});
