import {HeadingText} from './headingFonts';
import {useLanguage} from './language';
import React, {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Animated, Platform, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {MAX_NOTES} from './engine';
import PianoKeyboard from './PianoKeyboard';
import RollPlayhead from './RollPlayhead';
import {indexNotesByPitch, notesInRange, rollGrid, rollTickAt} from './rollTimeline';
import {C, tracks, useNativeDriver} from './ui';

const PIANO_LAYOUT = {rows:12, rowHeight:20, gutterWidth:44};
const DRUM_LAYOUT = {rows:8, rowHeight:32, gutterWidth:64};
const HOLD_MS = 360;
const TOUCH_SLOP = 7;
const CURSOR_HIT_SLOP = 10;
const NOTE_NAMES = ['До', 'До♯', 'Ре', 'Ре♯', 'Ми', 'Фа', 'Фа♯', 'Соль', 'Соль♯', 'Ля', 'Си♭', 'Си'];
const DRUMS = [
  [36,'Бочка'], [38,'Малый'], [42,'Хэт закр.'], [46,'Хэт откр.'], [39,'Хлопок'],
  [37,'Римшот'], [49,'Крэш'], [51,'Райд'], [45,'Том низ.'], [35,'Бас-бочка'],
  [40,'Малый эл.'], [41,'Том нап.'], [43,'Том нап. 2'], [44,'Пед. хэт'], [47,'Том ср.'],
  [48,'Том выс.'], [50,'Том верх.'], [52,'Чайна'], [53,'Колокол'], [54,'Бубен'],
  [55,'Сплэш'], [56,'Ковбелл'], [57,'Крэш 2'], [58,'Вибраслэп'], [59,'Райд 2'],
  [60,'Бонго в.'], [61,'Бонго н.'], [62,'Конга гл.'], [63,'Конга в.'], [64,'Конга н.'],
  [65,'Тимбал в.'], [66,'Тимбал н.'], [67,'Агого в.'], [68,'Агого н.'], [69,'Кабаса'],
  [70,'Маракас'], [71,'Свист к.'], [72,'Свист д.'], [73,'Гуиро к.'], [74,'Гуиро д.'],
  [75,'Клавес'], [76,'Короб. в.'], [77,'Короб. н.'], [78,'Куика гл.'], [79,'Куика'],
  [80,'Треуг. гл.'], [81,'Треуг.'],
];
const DRUM_LABELS = new Map(DRUMS);
const ALL_PITCHES = Array.from({length:128}, (_,index)=>127-index);
const VIOLIN_LOW_G = 55;
const VIOLIN_PITCHES = ALL_PITCHES.filter(pitch=>pitch>=VIOLIN_LOW_G);
const TRACK_COLORS = Object.fromEntries(tracks.map(({id,color})=>[id,color]));
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
let serial = 0;

function labelFor(part, pitch, t) {
  return part==='drums'
    ? t(DRUM_LABELS.get(pitch) || 'GM '+pitch)
    : t('{note} {octave}',{note:t(NOTE_NAMES[pitch%12]),octave:Math.floor(pitch/12)-1});
}

function mostUsedRange(trackNotes, part, rows) {
  if (part==='drums') return 0;
  if (!trackNotes.length) {
    if (part==='violin') return ALL_PITCHES.indexOf(VIOLIN_LOW_G+rows-1);
    if (part==='guitar1') return ALL_PITCHES.indexOf(40+rows-1);
    if (part==='guitar2') return ALL_PITCHES.indexOf(60+rows-1);
    return ALL_PITCHES.indexOf(part==='bass' ? 43 : 67);
  }
  const counts = new Array(128).fill(0);
  for (const note of trackNotes) counts[note.pitch]++;
  let index = 0, best = -1, score = 0;
  for (let pitch=0;pitch<128;pitch++) {
    score += counts[pitch];
    if (pitch>=rows) score -= counts[pitch-rows];
    if (pitch>=rows-1 && score>best) {
      best = score;
      index = 127-pitch;
    }
  }
  return index;
}

function Control({children, label, onPress, disabled, selected, danger}) {
  const {t}=useLanguage();
  return <Pressable accessibilityRole="button" accessibilityLabel={t(label)}
    accessibilityState={{disabled:!!disabled, selected:!!selected}}
    disabled={disabled} onPress={onPress} hitSlop={2}
    style={({pressed})=>[s.control, selected && s.activeControl, danger && s.dangerControl,
      pressed && s.pressed, disabled && s.disabled]}>
    <Text style={[s.controlText, selected && s.activeText, danger && s.dangerText]}>{typeof children==='string'?t(children):children}</Text>
  </Pressable>;
}

const BarNotes = memo(function BarNotes({bar, barTicks, width, rowHeight, color, index, visibleRows, selectedId, preview}) {
  const start = bar * barTicks;
  const end = start + barTicks;
  const shapes = [];
  const padding=Math.round(rowHeight*.18);
  for (const {pitch,row} of visibleRows) {
    const notes = notesInRange(index,pitch,start,end);
    if (preview?.pitch===pitch) notes.push(preview);
    for (const note of notes) {
      if (preview && note.id===preview.id && note!==preview) continue;
      const left = Math.max(note.start,start);
      const right = Math.min(note.start+note.duration,end);
      if (right<=left) continue;
      const selected = note.id===selectedId;
      shapes.push(<View key={note.id} style={[s.note,{
        left:(left-start)*width/barTicks+1, width:Math.max(3,(right-left)*width/barTicks-2),
        top:row*rowHeight+padding,height:rowHeight-2*padding,backgroundColor:selected?C.white:color,
        opacity:selected?1:.67+.33*note.velocity/127
      },selected && s.selectedNote]} />);
    }
  }
  return shapes;
});

const LaneBackground = memo(function LaneBackground({pitches,rowHeight}) {
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    {pitches.map((pitch,row)=><View key={pitch} style={[s.lane,{top:row*rowHeight,height:rowHeight},
      row%2===1 && s.laneAlt]} />)}
  </View>;
});

const Divisions = memo(function Divisions({width,columns}) {
  return columns.map(i=><View key={i} style={[s.division,{left:i*width/columns.length},
    i%4===0 && s.beatLine,i===0 && s.barLine]} />);
});

function Editor({notes, part, bars=1, initialBar=0, onChange, playhead=null, playing=false, scrubbing=false, bpm=120, timeSignature, transport, lengthTicks, onGridTouchChange}) {
  const {t}=useLanguage();
  const {barTicks,beatTicks,stepTicks,beats,columns,lengths}=useMemo(()=>rollGrid(timeSignature),[timeSignature]);
  const {rows,rowHeight,gutterWidth}=part==='drums'?DRUM_LAYOUT:PIANO_LAYOUT;
  const [selectedId,setSelectedId] = useState(null);
  const [gridWidth,setGridWidth] = useState(0);
  const [preview,setPreview] = useState(null);
  const [length,setLength] = useState(part==='drums'?stepTicks:stepTicks*2);
  const [velocity,setVelocity] = useState(86);
  const horizontal = useRef(null);
  const vertical = useRef(null);
  const gridSurface = useRef(null);
  const gesture = useRef(null);
  const cursorPositionRef = useRef(null);
  const outerLocked = useRef(false);
  const scrollX = useRef(new Animated.Value(0)).current;
  const offsetX = useRef(0);
  const rollSeek=useRef(null), rulerTouch=useRef(null), transportRef=useRef(transport);
  transportRef.current=transport;
  const widthRef = useRef(0);
  const trackNotes = useMemo(()=>notes.filter(note=>note.part===part),[notes,part]);
  const noteIndex = useMemo(()=>indexNotesByPitch(trackNotes),[trackNotes]);
  const selected = useMemo(()=>selectedId==null ? null : trackNotes.find(note=>note.id===selectedId),[trackNotes,selectedId]);
  const pitchList = useMemo(()=>{
    if (part==='drums') return [...new Set([...DRUM_LABELS.keys(), ...trackNotes.map(note=>note.pitch)])];
    if (part!=='violin') return ALL_PITCHES;
    // Retain imported pitches below the violin's open G string.
    const lowest=trackNotes.reduce((low,note)=>Math.min(low,note.pitch),VIOLIN_LOW_G);
    return lowest===VIOLIN_LOW_G ? VIOLIN_PITCHES : ALL_PITCHES.slice(0,128-lowest);
  },[part,trackNotes]);
  const initialRow = useRef(null);
  if (initialRow.current===null) {
    initialRow.current = clamp(mostUsedRange(trackNotes,part,rows),0,pitchList.length-rows);
  }
  const offsetY = useRef(initialRow.current*rowHeight);
  const [rowBand,setRowBand] = useState(()=>Math.floor(initialRow.current/rows));
  const visibleRows = useMemo(()=>{
    const from = Math.max(0,(rowBand-1)*rows);
    const to = Math.min(pitchList.length,(rowBand+3)*rows);
    return pitchList.slice(from,to).map((pitch,i)=>({pitch,row:from+i}));
  },[pitchList,rowBand,rows]);
  const songEnd = useMemo(()=>Math.max(1,lengthTicks ?? barTicks*Math.max(1,bars,notes.reduce((end,note)=>
    Math.max(end,Math.ceil((note.start+note.duration)/barTicks)),0))),[lengthTicks,notes,bars,barTicks]);
  const count = Math.ceil(songEnd/barTicks);
  const tick = Number.isFinite(playhead) ? clamp(playhead,0,songEnd) : null;
  const cursorBar = Math.min(count-1,Math.floor((tick ?? 0)/barTicks));
  const [bar,setBar] = useState(()=>playing ? cursorBar : initialBar);
  const previousTransport = useRef({playing,scrubbing,tick,cursorBar,notes});
  const pendingBar = useRef(null);
  const barNumbers = useMemo(()=>Array.from({length:count},(_,i)=>i),[count]);
  const currentBar = clamp(bar,0,count-1);
  const beatLabelStride=Math.max(1,Math.ceil(24*beats.length/(gridWidth || 1)));
  const activeLength = selected?.duration ?? length;
  const activeVelocity = selected?.velocity ?? velocity;
  const height = pitchList.length*rowHeight;
  const viewportHeight = rows*rowHeight;
  const headerShift = useMemo(()=>Animated.multiply(Animated.modulo(scrollX,gridWidth || 1),-1),[scrollX,gridWidth]);
  const onTimeScroll = useMemo(()=>Animated.event(
    [{nativeEvent:{contentOffset:{x:scrollX}}}],{useNativeDriver}),[scrollX]);

  useEffect(()=>()=>{
    clearTimeout(gesture.current?.timer);
    if (outerLocked.current) onGridTouchChange?.(false);
  },[onGridTouchChange]);

  function lockPage(locked) {
    if (outerLocked.current===locked) return;
    outerLocked.current=locked;
    onGridTouchChange?.(locked);
  }

  function previewRollSeek(x) {
    const session=rollSeek.current;
    if (!session) return;
    const next=clamp(Math.round(rollTickAt(clamp(x,0,session.width),session.offset,session.width,barTicks)),0,songEnd);
    if (next!==session.tick) {
      session.tick=next;
      transportRef.current.onPreview(next);
    }
  }

  function beginRollSeek(x) {
    if (!gridWidth || !transportRef.current || rollSeek.current) return;
    rollSeek.current={offset:offsetX.current,width:gridWidth,tick:null};
    transportRef.current.onScrubbingChange(true);
    previewRollSeek(x);
  }

  function finishRollSeek(x) {
    if (!rollSeek.current) return;
    previewRollSeek(x);
    const chosen=rollSeek.current.tick;
    rollSeek.current=null;
    try { transportRef.current.onCommit(chosen); }
    finally { transportRef.current.onScrubbingChange(false); }
  }

  function cancelRollSeek() {
    rulerTouch.current=null;
    if (!rollSeek.current) return;
    rollSeek.current=null;
    transportRef.current.onCancel();
    transportRef.current.onScrubbingChange(false);
  }

  useEffect(()=>()=>cancelRollSeek(),[]);

  function rulerPosition(pageX) {
    const finger=rulerTouch.current;
    return finger.x+pageX-finger.pageX;
  }

  // The fixed overlay owns both axes. Scroll views only display the requested offsets.
  // Keeping these refs synchronous also makes a tap immediately after a fast swipe accurate.
  const scrollToPosition = useCallback((x,y,force=false)=>{
    const nextX=clamp(x,0,(count-1)*gridWidth);
    const nextY=clamp(y,0,height-viewportHeight);
    if (gridWidth>0 && (force || nextX!==offsetX.current)) {
      offsetX.current=nextX;
      horizontal.current?.scrollToOffset({offset:nextX,animated:false});
      setBar(Math.round(nextX/gridWidth));
    }
    if (force || nextY!==offsetY.current) {
      offsetY.current=nextY;
      vertical.current?.scrollTo({y:nextY,animated:false});
      setRowBand(Math.floor(nextY/viewportHeight));
    }
  },[count,gridWidth,height,viewportHeight]);

  useEffect(()=>{
    const grid=gridSurface.current;
    if (Platform.OS!=='web' || !grid || !gridWidth) return;
    function scrollWheel(event) {
      if (event.ctrlKey) return;
      event.preventDefault();
      const unit=event.deltaMode===1 ? rowHeight : event.deltaMode===2 ? viewportHeight : 1;
      const horizontalWheel=event.shiftKey && !event.deltaX;
      const dx=horizontalWheel ? event.deltaY : event.deltaX;
      const dy=horizontalWheel ? 0 : event.deltaY;
      scrollToPosition(offsetX.current+dx*unit,offsetY.current+dy*unit);
    }
    grid.addEventListener('wheel',scrollWheel,{passive:false});
    return ()=>grid.removeEventListener('wheel',scrollWheel);
  },[scrollToPosition,rowHeight,viewportHeight,gridWidth]);

  useLayoutEffect(()=>{
    if (!gridWidth) return;
    const old=previousTransport.current;
    previousTransport.current={playing,scrubbing,tick,cursorBar,notes};
    if (rollSeek.current) return;
    if (playing && !scrubbing) {
      pendingBar.current=null;
      if (gesture.current || (old.playing && old.cursorBar===cursorBar && !old.scrubbing)) return;
    } else {
      if (tick===old.tick && !(scrubbing && !old.scrubbing)) return;
      // An edit also stops audio. Keep the edited notes visible when that happens.
      if (tick===null && notes!==old.notes) return;
      if (gesture.current) {
        pendingBar.current=cursorBar;
        return;
      }
    }
    scrollToPosition(cursorBar*gridWidth,offsetY.current);
  },[playing,scrubbing,tick,cursorBar,gridWidth,notes,scrollToPosition]);

  function resizeTimeline(event) {
    const width=event.nativeEvent.layout.width;
    if (!width || width===widthRef.current) return;
    const oldWidth=widthRef.current;
    widthRef.current=width;
    if (oldWidth) {
      cancelRollSeek();
      clearGesture();
      offsetX.current=clamp(offsetX.current/oldWidth,0,count-1)*width;
    } else {
      offsetX.current=(playing ? cursorBar : clamp(initialBar,0,count-1))*width;
    }
    setGridWidth(width);
  }

  function toBar(next) {
    scrollToPosition(clamp(next,0,count-1)*gridWidth,offsetY.current);
  }

  function revealTick(tick) {
    const x=tick/barTicks*gridWidth;
    if (x<offsetX.current || x>=offsetX.current+gridWidth) toBar(Math.floor(tick/barTicks));
  }

  function changeNote(id,values) {
    onChange(notes.map(note=>note.id===id ? {...note,...values} : note));
  }

  function removeNote(id) {
    const remaining=notes.filter(note=>note.id!==id);
    if (selectedId===id) setSelectedId(null);
    if (remaining.length!==notes.length) onChange(remaining);
  }

  function clearGesture() {
    clearTimeout(gesture.current?.timer);
    if (gesture.current?.seeking) cancelRollSeek();
    gesture.current=null;
    setPreview(null);
    lockPage(false);
    if (pendingBar.current!==null) {
      toBar(pendingBar.current);
      pendingBar.current=null;
    }
  }

  function onGrant(event) {
    clearTimeout(gesture.current?.timer);
    lockPage(true);
    const {locationX,locationY,pageX,pageY}=event.nativeEvent;
    const gutter=locationX<gutterWidth;
    const localX=locationX-gutterWidth;
    const visibleTick=cursorPositionRef.current?.() ?? tick ?? 0;
    const cursorX=visibleTick*gridWidth/barTicks-offsetX.current;
    const nearCursor=!gutter && gridWidth>0 && cursorX>=-2 && cursorX<gridWidth && Math.abs(localX-cursorX)<=CURSOR_HIT_SLOP;
    const row=clamp(Math.floor((locationY+offsetY.current)/rowHeight),0,pitchList.length-1);
    const pitch=pitchList[row];
    const touchTick=gridWidth>0 ? rollTickAt(localX,offsetX.current,gridWidth,barTicks) : -1;
    const editable=!gutter && touchTick>=0 && touchTick<songEnd;
    const start=editable ? Math.floor(touchTick/stepTicks)*stepTicks : null;
    const nearby=editable ? notesInRange(noteIndex,pitch,start,start+stepTicks) : [];
    const hit=nearby.find(note=>note.start<=touchTick && note.start+note.duration>touchTick) ||
      nearby.find(note=>note.start>=start);
    const current={pageX,pageY,x:offsetX.current,y:offsetY.current,gutter,row,pitch,start,hit,
      cursorX,nearCursor,seeking:false,swiped:false,held:false};
    gesture.current=current;
    if (hit) {
      current.timer=setTimeout(()=>{
        if (gesture.current!==current || current.swiped) return;
        current.held=true;
        setSelectedId(hit.id);
      },HOLD_MS);
    }
    // In the RN responder system, true prevents Android ancestors intercepting the drag.
    return true;
  }

  function moveGesture(current,pageX,pageY) {
    const dx=pageX-current.pageX, dy=pageY-current.pageY;
    if (Platform.OS==='web' && current.hit && !current.nearCursor && !current.held &&
        Math.max(Math.abs(dx),Math.abs(dy))>=TOUCH_SLOP) {
      clearTimeout(current.timer);
      current.held=true;
      setSelectedId(current.hit.id);
    }
    if (!current.held) {
      if (!current.swiped) {
        if (Math.max(Math.abs(dx),Math.abs(dy))<TOUCH_SLOP) return;
        clearTimeout(current.timer);
        current.swiped=true;
        if (current.nearCursor && Math.abs(dx)>Math.abs(dy)) {
          current.seeking=true;
          beginRollSeek(current.cursorX);
        }
      }
      if (current.seeking) previewRollSeek(current.cursorX+dx);
      else scrollToPosition(current.gutter ? current.x : current.x-dx,current.y-dy);
      return;
    }
    const row=clamp(current.row+Math.round(dy/rowHeight),0,pitchList.length-1);
    const start=clamp(current.hit.start+Math.round(rollTickAt(dx,0,gridWidth,barTicks)/stepTicks)*stepTicks,0,Math.max(0,songEnd-current.hit.duration));
    if (current.moved?.pitch===pitchList[row] && current.moved.start===start) return;
    current.moved={...current.hit,pitch:pitchList[row],start};
    setPreview(current.moved);
  }

  function onMove(event) {
    const current=gesture.current;
    if (!current) return;
    const {pageX,pageY}=event.nativeEvent;
    moveGesture(current,pageX,pageY);
  }

  function onRelease(event) {
    const current=gesture.current;
    if (current) {
      const {pageX,pageY}=event.nativeEvent;
      moveGesture(current,pageX,pageY);
      if (current.seeking) {
        current.seeking=false;
        try { finishRollSeek(current.cursorX+pageX-current.pageX); }
        finally { clearGesture(); }
        return;
      }
    }
    clearGesture();
    if (!current || current.swiped || current.start===null) return;
    if (current.hit) {
      if (!current.held) {
        removeNote(current.hit.id);
        return;
      }
      const moved=current.moved;
      if (moved && (moved.pitch!==current.hit.pitch || moved.start!==current.hit.start)) {
        changeNote(moved.id,{pitch:moved.pitch,start:moved.start});
        revealTick(moved.start);
      }
      return;
    }
    if (notes.length>=MAX_NOTES) return;
    const id='edit-'+Date.now().toString(36)+'-'+(++serial);
    setSelectedId(id);
    onChange([...notes,{id,part,pitch:current.pitch,start:current.start,
      duration:Math.min(length,songEnd-current.start),velocity}]);
  }

  function chooseLength(value) {
    setLength(value);
    if (selected) changeNote(selected.id,{duration:Math.min(value,songEnd-selected.start)});
  }

  function changeVelocity(delta) {
    const value=clamp(activeVelocity+delta,1,127);
    setVelocity(value);
    if (selected) changeNote(selected.id,{velocity:value});
  }

  function shift(tickDelta,pitchDelta) {
    if (!selected) return;
    const start=clamp(selected.start+tickDelta,0,Math.max(0,songEnd-selected.duration));
    const row=clamp(pitchList.indexOf(selected.pitch)+pitchDelta,0,pitchList.length-1);
    const pitch=pitchList[row];
    if (start===selected.start && pitch===selected.pitch) return;
    changeNote(selected.id,{start,pitch});
    revealTick(start);
    if (row*rowHeight<offsetY.current || (row+1)*rowHeight>offsetY.current+viewportHeight) {
      scrollToPosition(offsetX.current,(row-3)*rowHeight);
    }
  }

  function renderBar({item:cell}) {
    const start=cell*barTicks, end=start+barTicks;
    return <View style={{width:gridWidth,height}}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Divisions width={gridWidth} columns={columns}/>
        <BarNotes bar={cell} width={gridWidth} barTicks={barTicks} rowHeight={rowHeight} color={TRACK_COLORS[part]} index={noteIndex}
          visibleRows={visibleRows} selectedId={selectedId} preview={preview}/>
        {end>songEnd && <View style={[s.beyondEnd,{left:(songEnd-start)*gridWidth/barTicks}]}/>}
      </View>
    </View>;
  }

  function goto(next) {
    clearGesture();
    setSelectedId(null);
    toBar(next);
  }

  return <View style={s.shell}>
    <View style={s.topRow}>
      <HeadingText style={s.barTitle}>{t('Такт {bar}',{bar:currentBar+1})}<Text style={s.barTotal}> / {count}</Text></HeadingText>
      <View style={s.controls}>
        <Control label="Первый такт" disabled={currentBar===0} onPress={()=>goto(0)}>«</Control>
        <Control label="Предыдущий такт" disabled={currentBar===0} onPress={()=>goto(currentBar-1)}>‹</Control>
        <Control label="Следующий такт" disabled={currentBar===count-1} onPress={()=>goto(currentBar+1)}>›</Control>
        <Control label="Последний такт" disabled={currentBar===count-1} onPress={()=>goto(count-1)}>»</Control>
      </View>
    </View>
    <View style={s.matrix}>
      <View style={s.beats}>
        <View style={{width:gutterWidth}}/>
        <View style={s.beatWindow} onLayout={resizeTimeline} collapsable={false} accessible accessibilityRole="adjustable"
          accessibilityLabel={t('Курсор на шкале долей')} accessibilityValue={{min:0,max:songEnd,now:tick??0}}
          accessibilityActions={[{name:'increment'},{name:'decrement'}]}
          onAccessibilityAction={({nativeEvent:{actionName}})=>{
            if (!transport || !['increment','decrement'].includes(actionName)) return;
            const next=clamp((tick??0)+(actionName==='increment'?beatTicks:-beatTicks),0,songEnd);
            transport.onScrubbingChange(true);
            try {transport.onCommit(next);} finally {transport.onScrubbingChange(false);}
          }}
          onStartShouldSetResponder={()=>gridWidth>0}
          onResponderGrant={({nativeEvent:{locationX,pageX}})=>{
            rulerTouch.current={x:locationX,pageX};beginRollSeek(locationX);
          }}
          onResponderMove={({nativeEvent:{pageX}})=>{if(rulerTouch.current)previewRollSeek(rulerPosition(pageX));}}
          onResponderRelease={({nativeEvent:{pageX}})=>{
            if(rulerTouch.current)finishRollSeek(rulerPosition(pageX));
            rulerTouch.current=null;
          }}
          onResponderTerminationRequest={()=>false} onResponderTerminate={cancelRollSeek} onTouchCancel={cancelRollSeek}>
          {gridWidth>0 && <Animated.View pointerEvents="none" style={{width:gridWidth*2,flexDirection:'row',transform:[{translateX:headerShift}]}}>
            {[...beats,...beats].filter(beat=>(beat-1)%beatLabelStride===0).map((beat,i)=>
              <Text key={i} numberOfLines={1} style={[s.beat,{width:gridWidth/beats.length*Math.min(beatLabelStride,beats.length-beat+1)}]}>{beat}</Text>)}
          </Animated.View>}
        </View>
      </View>
      <View style={{height:viewportHeight}}>
        <ScrollView ref={vertical} style={{height:viewportHeight}} scrollEnabled={false}
          bounces={false} showsVerticalScrollIndicator={false}
          onContentSizeChange={()=>scrollToPosition(offsetX.current,offsetY.current,true)}>
          <View style={[s.gridRow,{height}]}>
            <View style={[s.gutter,{width:gutterWidth}]}>
              {part==='drums' ? pitchList.map(pitch=><View key={pitch} style={s.labelCell}>
                <Text style={s.pitch} numberOfLines={1} adjustsFontSizeToFit>{labelFor(part,pitch,t)}</Text>
              </View>) : <PianoKeyboard pitches={pitchList} rowHeight={rowHeight} width={gutterWidth}/>}
            </View>
            <View style={s.grid}>
              <LaneBackground pitches={pitchList} rowHeight={rowHeight}/>
              {gridWidth>0 && <Animated.FlatList key={gridWidth} ref={horizontal} horizontal data={barNumbers}
                showsHorizontalScrollIndicator={false} bounces={false} scrollEnabled={false}
                getItemLayout={(_,i)=>({length:gridWidth,offset:i*gridWidth,index:i})}
                initialScrollIndex={currentBar}
                renderItem={renderBar} keyExtractor={cell=>String(cell)} onScroll={onTimeScroll}
                onContentSizeChange={()=>scrollToPosition(offsetX.current,offsetY.current,true)}
                scrollEventThrottle={16}
                initialNumToRender={2} maxToRenderPerBatch={6} windowSize={7}/>}
            </View>
          </View>
        </ScrollView>
        <View ref={gridSurface} style={StyleSheet.absoluteFill} collapsable={false}
          accessibilityLabel={t('Нотная сетка')}
          onStartShouldSetResponder={()=>true}
          onResponderGrant={onGrant} onResponderMove={onMove}
          onResponderRelease={onRelease} onResponderTerminate={clearGesture}
          onResponderTerminationRequest={()=>false}/>
      </View>
      {gridWidth>0 && <RollPlayhead timeSignature={timeSignature} tick={tick} playing={playing && !scrubbing} bpm={bpm} width={gridWidth} positionAtTouchRef={cursorPositionRef}
        gutter={gutterWidth} scrollX={scrollX} end={songEnd}/>}
    </View>
    <Text style={s.hint}>{t(Platform.OS==='web'
      ? 'Щелчок добавляет или удаляет ноту. Перетащите ноту, чтобы переместить её. Колесо прокручивает высоту, Shift с колесом — такты. На трекпаде прокручивайте двумя пальцами.'
      : 'Касание пустой клетки добавляет ноту, касание ноты удаляет её. Удерживайте ноту для редактирования или переноса. Перетащите линию для перемотки. Листайте сетку в любом направлении.')}</Text>
    <View style={s.inspector}>
      <HeadingText style={s.inspectorTitle}>{selected ? labelFor(part,selected.pitch,t) : t('Новая нота')}</HeadingText>
      <View style={s.setting}>
        <Text style={s.settingLabel}>{t('Длина')}</Text>
        <View style={s.controls}>{lengths.map(([value,title])=>
          <Control key={value} label={t('Длительность {value}',{value:title})} selected={value===activeLength}
            onPress={()=>chooseLength(value)}>{title}</Control>)}</View>
      </View>
      <View style={s.setting}>
        <Text style={s.settingLabel}>{t('Сила')}</Text>
        <View style={s.controls}>
          <Control label="Тише" disabled={activeVelocity===1} onPress={()=>changeVelocity(-5)}>−</Control>
          <Text style={s.value}>{activeVelocity}</Text>
          <Control label="Громче" disabled={activeVelocity===127} onPress={()=>changeVelocity(5)}>+</Control>
        </View>
      </View>
      {selected && <>
        <View style={s.setting}>
          <Text style={s.settingLabel}>{t('Сдвинуть')}</Text>
          <View style={s.controls}>
            <Control label={stepTicks===120?'На шестнадцатую раньше':t('На {fraction} раньше',{fraction:lengths[0][1]})} onPress={()=>shift(-stepTicks,0)}>←</Control>
            <Control label={stepTicks===120?'На шестнадцатую позже':t('На {fraction} позже',{fraction:lengths[0][1]})} onPress={()=>shift(stepTicks,0)}>→</Control>
            <Control label="Строкой выше" onPress={()=>shift(0,-1)}>↑</Control>
            <Control label="Строкой ниже" onPress={()=>shift(0,1)}>↓</Control>
          </View>
        </View>
        <View style={s.actions}><Control danger label="Удалить выбранную ноту" onPress={()=>removeNote(selected.id)}>Удалить ноту</Control></View>
      </>}
    </View>
  </View>;
}

export default function TrackEditor(props) {
  return <Editor key={props.part+'-'+(props.timeSignature?.numerator??4)+'/'+(props.timeSignature?.denominator??4)} {...props} />;
}

const s=StyleSheet.create({
  shell:{gap:10},
  topRow:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  barTitle:{fontSize:17,color:C.white,fontWeight:'700'},
  barTotal:{fontSize:14,color:C.muted,fontWeight:'500'},
  controls:{flexDirection:'row',alignItems:'center',gap:5,flexWrap:'wrap'},
  control:{alignItems:'center',justifyContent:'center',minWidth:36,minHeight:38,
    borderRadius:9,paddingHorizontal:9,backgroundColor:C.raised},
  controlText:{fontSize:15,fontWeight:'600',color:C.actionText},
  activeControl:{backgroundColor:C.action},activeText:{color:C.actionInk},
  dangerControl:{backgroundColor:C.actionInk},dangerText:{color:C.rose},
  pressed:{opacity:.72},disabled:{opacity:.35},
  matrix:{overflow:'hidden',borderColor:C.border,borderWidth:1,borderRadius:13},
  beats:{height:44,flexDirection:'row',alignItems:'stretch',backgroundColor:C.accentPanel},
  beatWindow:{flex:1,justifyContent:'center',overflow:'hidden'},
  beat:{color:C.muted,fontSize:11,fontWeight:'700',paddingLeft:4},
  gridRow:{flexDirection:'row'},gutter:{backgroundColor:C.panel},
  labelCell:{height:DRUM_LAYOUT.rowHeight,justifyContent:'center',paddingHorizontal:5,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  pitch:{color:C.white,fontSize:12,fontWeight:'500'},
  grid:{flex:1,overflow:'hidden',backgroundColor:C.bg},
  lane:{position:'absolute',left:0,right:0,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border+'99'},
  laneAlt:{backgroundColor:C.panel},
  division:{position:'absolute',top:0,bottom:0,width:StyleSheet.hairlineWidth,backgroundColor:C.border+'99'},
  beatLine:{width:1,backgroundColor:C.border},barLine:{width:2,backgroundColor:C.fieldBorder},
  note:{position:'absolute',borderRadius:4},
  beyondEnd:{position:'absolute',top:0,bottom:0,right:0,backgroundColor:C.actionInk+'d6'},
  selectedNote:{borderWidth:2,borderColor:C.white},
  inspector:{gap:9,padding:12,backgroundColor:C.panel,borderRadius:13},
  inspectorTitle:{fontSize:15,fontWeight:'600',color:C.white},
  setting:{flexDirection:'row',alignItems:'center',gap:6,flexWrap:'wrap',justifyContent:'space-between'},
  settingLabel:{fontSize:13,fontWeight:'500',color:C.muted},
  value:{minWidth:33,textAlign:'center',fontVariant:['tabular-nums'],color:C.white,fontSize:14,fontWeight:'600'},
  hint:{fontSize:12,lineHeight:17,color:C.muted},actions:{alignSelf:'flex-start'}
});
