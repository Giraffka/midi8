import React from 'react';
import { registerRootComponent } from 'expo';
import {HeadingFontProvider} from './mobile/headingFonts';
import Studio from './mobile/Studio';
import IosMixerHost from './mobile/IosMixerHost';

function App() {
  return <HeadingFontProvider><Studio/><IosMixerHost/></HeadingFontProvider>;
}

registerRootComponent(App);
