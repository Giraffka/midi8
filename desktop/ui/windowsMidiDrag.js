import {encodeMidi} from '../../mobile/engine';
import {call} from './bridge';
import {toBase64} from './platform/filesystem';
import {Alert} from './reactNative';

// Pointer movement starts a native OLE file drag. Activation with the
// keyboard (or a single click) uses the same MIDI bytes in the save dialog.
export function attachWindowsMidiDrag(host) {
  const footer = document.createElement('footer');
  footer.className = 'midi8-export';
  const button = document.createElement('button');
  for (const [lang,text] of [['ru','Перетащить MIDI'],['en','Drag MIDI']]) {
    const span = document.createElement('span');
    span.dataset.lang = lang;
    span.textContent = text;
    button.append(span);
  }
  footer.append(button);
  document.body.append(footer);
  document.body.classList.add('midi8-with-export');

  async function exportProject(method) {
    try {
      const project = host.project;
      if (!project) throw new Error(document.documentElement.lang === 'en'
        ? 'Create an arrangement first.' : 'Сначала создайте аранжировку.');
      const {notes,bpm,lengthTicks,sections,timeSignature} = project;
      const bytes = encodeMidi(notes,bpm,lengthTicks,sections,timeSignature);
      await call(method, {filename:(project.title || 'midi8') + '.mid',base64:toBase64(bytes)});
    } catch (error) { Alert.alert('midi8', error.message); }
  }
  let origin, dragging = false;
  button.onpointerdown = e => {
    if (e.button !== 0) return;
    origin = [e.clientX,e.clientY];
    dragging = false;
    button.setPointerCapture(e.pointerId);
  };
  button.onpointermove = e => {
    if (!origin || !(e.buttons & 1) || Math.hypot(e.clientX-origin[0],e.clientY-origin[1]) < 4) return;
    origin = null;
    dragging = true;
    button.releasePointerCapture(e.pointerId);
    exportProject('midi.drag');
  };
  button.onpointerup = button.onpointercancel = () => { origin = null; };
  button.onclick = e => {
    if (!dragging || e.detail === 0) exportProject('midi.export');
    dragging = false;
  };
}
