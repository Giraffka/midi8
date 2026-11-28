import {call} from '../bridge';

export const isPasteButtonAvailable = false;
export const getStringAsync = () => call('system.clipboard');
export const ClipboardPasteButton = null;
