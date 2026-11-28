import React from 'react';
import {violin, 'guitar-electric' as guitar} from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json';
export default function MaterialCommunityIcons({name, size, color}) {
  return <span aria-hidden="true" className="midi8-icon"
    style={{fontFamily:'MaterialCommunityIcons',fontSize:size,color}}>{String.fromCodePoint(name==='violin' ? violin : guitar)}</span>;
}
