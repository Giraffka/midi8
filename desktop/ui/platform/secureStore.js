import {call} from '../bridge';

const languageKey = 'midi8.interface-language.v1';
const credential = 'struny.openai.personal.v1';
let language = 'ru';
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1;
export async function initializePreferences() {
  language = await call('settings.language') === 'en' ? 'en' : 'ru';
  document.documentElement.lang = language;
}
export function getItem(name) {
  if (name !== languageKey) throw new Error('Unknown preference');
  return language;
}
export function setItem(name, value) {
  if (name !== languageKey || !['en','ru'].includes(value)) throw new Error('Unknown preference');
  language = value;
  document.documentElement.lang = language;
  return call('settings.setLanguage', {language:value});
}
function verifyCredential(name) {
  if (name !== credential) throw new Error('Unknown Keychain item');
}
export function getItemAsync(name) {
  verifyCredential(name);
  return call('key.get');
}
export function setItemAsync(name, value) {
  verifyCredential(name);
  return call('key.set', {value});
}
export function deleteItemAsync(name) {
  verifyCredential(name);
  return call('key.remove');
}
