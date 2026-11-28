import {call} from '../bridge';
import {pickedFile} from './filesystem';

export async function getDocumentAsync() {
  const asset = await call('midi.open');
  return asset ? {canceled:false, assets:[pickedFile(asset)]} : {canceled:true, assets:[]};
}
