import React from 'react';
import {createRoot} from 'react-dom/client';
import Studio from '../../mobile/Studio';
import {HeadingFontProvider} from '../../mobile/headingFonts';
import {initializePreferences} from './platform/secureStore';
import {installOpenAIFetch} from './platform/network';
import {prepareStudioHost} from './projectHost';
import {attachWindowsMidiDrag} from './windowsMidiDrag';
import './studio.css';

const container = document.getElementById('root');
function showFailure(error) {
  container.setAttribute('role','alert');
  container.removeAttribute('aria-busy');
  container.textContent = 'Не удалось открыть midi8. ' + (error?.message || String(error));
}

async function mount() {
  installOpenAIFetch();
  const [host] = await Promise.all([prepareStudioHost(), initializePreferences()]);
  if (window.chrome?.webview) attachWindowsMidiDrag(host);
  createRoot(container, {onUncaughtError:showFailure}).render(
    <HeadingFontProvider><Studio host={host}/></HeadingFontProvider>
  );
  container.removeAttribute('aria-busy');
}
mount().catch(showFailure);
