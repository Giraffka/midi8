import {useLanguage} from './language';
import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {PPQ} from './engine';
import {ticksPerBar} from './meter';
import {C} from './ui';

const THUMB = 22;
const SLOP = 6;
const clamp = (value, min, max) => Math.max(min,Math.min(max,value));

function tickAt(x,width,max) {
  const fraction=clamp((x-THUMB/2)/Math.max(1,width-THUMB),0,1);
  return Math.round(fraction*max);
}

function clock(tick,bpm) {
  const seconds=Math.floor(tick/PPQ*60/bpm);
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

export default function PlaybackSlider({value,max,bpm,onPreview,onCommit,onCancel,onScrubbingChange,timeSignature}) {
  const {t}=useLanguage();
  const barTicks=ticksPerBar(timeSignature);
  const [preview,setPreview] = useState(null);
  const width = useRef(0);
  const gesture = useRef(null);
  const callbacks = useRef(null);
  callbacks.current={onPreview,onCommit,onCancel,onScrubbingChange};
  const limit=Number.isFinite(max)?Math.max(0,Math.round(max)):0;
  const tick=clamp(preview??(Number.isFinite(value)?Math.round(value):0),0,limit);
  const position=(limit?100*tick/limit:0)+'%';

  function cancel() {
    const active=gesture.current?.active;
    gesture.current=null;
    if (!active) return;
    setPreview(null);
    try { callbacks.current.onCancel?.(); }
    finally { callbacks.current.onScrubbingChange?.(false); }
  }

  useEffect(()=>{
    if (gesture.current && gesture.current.limit!==limit) cancel();
  },[limit]);
  useEffect(()=>()=>{
    const active=gesture.current?.active;
    gesture.current=null;
    if (active) {
      try { callbacks.current.onCancel?.(); }
      finally { callbacks.current.onScrubbingChange?.(false); }
    }
  },[]);

  function grant({nativeEvent:event}) {
    if (event.touches?.length>1 || !limit || width.current<=THUMB) return;
    gesture.current={x:event.locationX,pageX:event.pageX,pageY:event.pageY,limit,active:false,last:null};
  }

  function update(event,release) {
    const drag=gesture.current;
    if (!drag) return;
    if (event.touches?.length>1 || limit!==drag.limit) { cancel(); return; }
    const dx=event.pageX-drag.pageX, dy=event.pageY-drag.pageY;
    if (!drag.active) {
      const distance=Math.max(Math.abs(dx),Math.abs(dy));
      if (distance>=SLOP && Math.abs(dy)>Math.abs(dx)) { cancel(); return; }
      if (!release && distance<SLOP) return;
      drag.active=true;
      callbacks.current.onScrubbingChange?.(true);
    }
    const next=tickAt(drag.x+dx,width.current,limit);
    if (drag.last!==next) {
      drag.last=next;
      if (!release) setPreview(next);
      callbacks.current.onPreview?.(next);
    }
    if (release) {
      gesture.current=null;
      setPreview(null);
      try { callbacks.current.onCommit?.(next); }
      finally { callbacks.current.onScrubbingChange?.(false); }
    }
  }

  function adjust({nativeEvent:{actionName}}) {
    if (!limit || gesture.current || !['increment','decrement'].includes(actionName)) return;
    const next=clamp(tick+(actionName==='increment'?barTicks:-barTicks),0,limit);
    if (next===tick) return;
    callbacks.current.onScrubbingChange?.(true);
    try {
      callbacks.current.onPreview?.(next);
      callbacks.current.onCommit?.(next);
    } finally { callbacks.current.onScrubbingChange?.(false); }
  }

  const description=bpm>0 && Number.isFinite(bpm)
    ? t('{position} из {length}',{position:clock(tick,bpm),length:clock(limit,bpm)})
    : t('Такт {bar}',{bar:1+Math.floor(Math.min(tick,Math.max(0,limit-1))/barTicks)});
  return <View accessible accessibilityRole="adjustable" accessibilityLabel={t('Позиция воспроизведения')}
    accessibilityHint={t('Изменение на один такт')} accessibilityState={{disabled:!limit}}
    accessibilityValue={{min:0,max:limit,now:tick,text:description}}
    accessibilityActions={[{name:'increment',label:t('На такт вперёд')},{name:'decrement',label:t('На такт назад')}]}
    onAccessibilityAction={adjust} style={styles.target}
    onLayout={({nativeEvent:{layout}})=>{
      if (layout.width!==width.current) { cancel(); width.current=layout.width; }
    }}
    onStartShouldSetResponder={()=>limit>0 && width.current>THUMB}
    onResponderGrant={grant} onResponderStart={e=>{if (e.nativeEvent.touches?.length>1) cancel();}}
    onResponderMove={e=>update(e.nativeEvent,false)}
    onResponderRelease={e=>update(e.nativeEvent,true)} onResponderTerminate={cancel}
    onResponderTerminationRequest={()=>!gesture.current?.active} onTouchCancel={cancel}>
    <View pointerEvents="none" style={styles.inner}>
      <View style={styles.track}><View style={[styles.fill,{width:position}]}/></View>
      <View style={[styles.thumb,{left:position}]}/>
    </View>
  </View>;
}

const styles=StyleSheet.create({
  target:{height:48,alignSelf:'stretch',justifyContent:'center'},
  inner:{height:THUMB,marginHorizontal:THUMB/2,justifyContent:'center'},
  track:{height:8,borderRadius:4,borderWidth:1,borderColor:C.raised,backgroundColor:C.muted,overflow:'hidden'},
  fill:{height:'100%',backgroundColor:C.accentPanel},
  thumb:{position:'absolute',top:0,width:THUMB,height:THUMB,marginLeft:-THUMB/2,borderRadius:THUMB/2,
    borderWidth:2,borderColor:C.actionInk,backgroundColor:C.action}
});
