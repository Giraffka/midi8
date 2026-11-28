import React from 'react';
import glyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json';
export default function Ionicons({name, size, color}) {
  return <span aria-hidden="true" className="midi8-icon"
    style={{fontFamily:'Ionicons',fontSize:size,color}}>{String.fromCodePoint(glyphs[name] ?? glyphs['help-circle-outline'])}</span>;
}
