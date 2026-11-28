import {useEffect, useState} from 'react';

export function useFonts(families) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    const faces = families.flatMap(({fontFamily, fontDefinitions}) => fontDefinitions.map(({path, weight}) => {
      const face = new FontFace(fontFamily, 'url("' + path + '")', {weight:String(weight)});
      document.fonts.add(face);
      return face;
    }));
    Promise.all(faces.map(face=>face.load())).then(
      () => { if (mounted) setReady(true); },
      () => {} // Keep the readable system fallback if a font cannot be decoded.
    );
    return () => { mounted = false; for (const face of faces) document.fonts.delete(face); };
  }, [families]);
  return [ready, null];
}
