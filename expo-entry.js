import React from 'react';
import { registerRootComponent } from 'expo';
import {HeadingFontProvider} from './mobile/headingFonts';
import Studio from './mobile/Studio';

function App() {
  return <HeadingFontProvider><Studio/></HeadingFontProvider>;
}

registerRootComponent(App);
