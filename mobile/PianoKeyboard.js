import {useLanguage} from './language';
import React, {memo} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {C} from './ui';

const blackNotes=new Set([1,3,6,8,10]);
const names=['До','До-диез','Ре','Ре-диез','Ми','Фа','Фа-диез','Соль','Соль-диез','Ля','Си-бемоль','Си'];

function PianoKeyboard({pitches,rowHeight,width}) {
  const {t}=useLanguage();
  return <View style={[styles.keyboard,{width}]}>
    {pitches.map(pitch=>{
      const semitone=pitch%12;
      const octave=Math.floor(pitch/12)-1;
      const black=blackNotes.has(semitone);
      // Two white keys meet halfway across the intervening black key's lane.
      const seam=black ? rowHeight/2 : blackNotes.has((pitch+1)%12) ? null : 0;
      return <View key={pitch} accessible accessibilityLabel={t('{note}, октава {octave}',{note:t(names[semitone]),octave})}
        style={[styles.lane,{height:rowHeight}]}>
        {seam!==null && <View style={[styles.seam,{top:seam}]}/>}
        {black && <View style={[styles.black,{height:rowHeight*.8}]}/>}
        {semitone===0 && <Text allowFontScaling={false} style={styles.octave}>{'C'+octave}</Text>}
      </View>;
    })}
  </View>;
}

export default memo(PianoKeyboard);

const styles=StyleSheet.create({
  keyboard:{backgroundColor:C.muted,borderRightWidth:1,borderRightColor:C.border},
  lane:{justifyContent:'center'},
  seam:{position:'absolute',left:0,right:0,height:StyleSheet.hairlineWidth,backgroundColor:C.border},
  black:{width:'65%',backgroundColor:C.bg,borderTopRightRadius:3,borderBottomRightRadius:3,
    borderBottomWidth:2,borderBottomColor:C.actionInk},
  octave:{position:'absolute',right:3,fontSize:10,lineHeight:13,includeFontPadding:false,color:C.panel,fontWeight:'700'}
});
