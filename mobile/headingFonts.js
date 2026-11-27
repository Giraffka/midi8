import React, {createContext, useContext} from 'react';
import {Text} from 'react-native';
import {useFonts} from 'expo-font';

const family='JetBrains Mono';
const fonts=[{
  fontFamily:family,
  fontDefinitions:[
    {path:require('../assets/fonts/JetBrainsMono-SemiBold.ttf'),weight:600},
    {path:require('../assets/fonts/JetBrainsMono-Bold.ttf'),weight:700},
    {path:require('../assets/fonts/JetBrainsMono-ExtraBold.ttf'),weight:800}
  ]
}];
const FontReady=createContext(false);
const headingFace={fontFamily:family};

export function HeadingFontProvider({children}) {
  const [loaded]=useFonts(fonts);
  return <FontReady.Provider value={loaded}>{children}</FontReady.Provider>;
}

export function HeadingText({style,...props}) {
  const ready=useContext(FontReady);
  return <Text {...props} style={ready?[style,headingFace]:style}/>;
}
