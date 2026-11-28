import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {Animated, Easing, StyleSheet, View} from 'react-native';
import {PPQ} from './engine';
import {ticksPerBar} from './meter';
import {C, useNativeDriver} from './ui';

// The playlist reports its audio position every 100 ms. Animate only the gap to
// the next report so buffering or an interrupted session cannot accumulate drift.
const reportMs=100;
const cursorColor='#f6c2de';

export default function RollPlayhead({tick,playing,bpm,width,gutter,scrollX,end,positionAtTouchRef,timeSignature}) {
  const barTicks=ticksPerBar(timeSignature);
  const [position]=React.useState(()=>new Animated.Value(tick??0));
  const last=useRef(null);
  const translateX=useMemo(()=>Animated.subtract(Animated.multiply(position,width/barTicks),scrollX),
    [position,width,scrollX,barTicks]);

  useLayoutEffect(()=>{
    const previous=last.current;
    last.current={tick,playing};
    const endOfLastPage=Math.ceil(end/barTicks)*barTicks;
    const lastVisibleTick=Math.min(end,Math.max(0,endOfLastPage-2*barTicks/width));
    const anchor=Math.min(tick??0,lastVisibleTick);
    if (positionAtTouchRef) positionAtTouchRef.current=()=>anchor;
    position.setValue(anchor);
    if (!playing || tick==null || !previous?.playing || previous.tick==null || tick<=previous.tick) return;
    const nextBoundary=(Math.floor(tick/barTicks)+1)*barTicks;
    const next=Math.min(tick+reportMs*bpm*PPQ/60000,nextBoundary-2*barTicks/width,lastVisibleTick);
    if (next<=anchor) return;
    const start=performance.now();
    if (positionAtTouchRef) positionAtTouchRef.current=()=>anchor+
      (next-anchor)*Math.min(1,(performance.now()-start)/reportMs);
    const animation=Animated.timing(position,{toValue:next,duration:reportMs,easing:Easing.linear,
      useNativeDriver,isInteraction:false});
    animation.start();
    return ()=>animation.stop();
  },[tick,playing,bpm,end,width,position,positionAtTouchRef,barTicks]);

  return <View pointerEvents="none" accessible={false} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" style={[styles.viewport,{left:gutter}]}>
    <Animated.View style={[styles.cursor,{transform:[{translateX}]}]}>
      <View style={styles.line}/><View style={styles.cap}/>
    </Animated.View>
  </View>;
}

const styles=StyleSheet.create({
  viewport:{position:'absolute',top:0,right:0,bottom:0,overflow:'hidden'},
  cursor:{position:'absolute',left:0,top:0,bottom:0,width:3,backgroundColor:C.bg},
  line:{position:'absolute',left:0,width:2,top:0,bottom:0,backgroundColor:cursorColor},
  cap:{position:'absolute',top:0,left:-6,width:0,height:0,borderLeftWidth:7,borderRightWidth:7,
    borderTopWidth:10,borderLeftColor:'transparent',borderRightColor:'transparent',borderTopColor:cursorColor}
});
