import {useLanguage} from './language';
import React, {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Animated, FlatList, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {bindArrangementScroll} from './arrangementPointerScroll';
import {normalizeTimeSignature,ticksPerBar} from './meter';
import {indexNotesByPitch, notesInRange} from './rollTimeline';
import {noteCountLabel} from './secondaryTranslations';
import {C, Icon, tracks, useNativeDriver} from './ui';

const VISIBLE_BARS = 2;
const RULER_HEIGHT = 46;
const LABEL_WIDTH = 92;
const ROW_HEIGHT = 58;
const DRUM_CYMBALS = new Set([42,44,46,49,51,52,53,54,55,56,57,58,59]);
const pct = fraction => 100*fraction+'%';

function trackIndex(notes) {
  const groups = {};
  for (const {id} of tracks) groups[id]=[];
  for (const note of notes) groups[note.part]?.push(note);
  const result = {};
  for (const {id} of tracks) {
    const lanes = indexNotesByPitch(groups[id]);
    const pitches = [...lanes.keys()];
    const low = pitches.length ? Math.min(...pitches) : 0;
    const high = pitches.length ? Math.max(...pitches) : 0;
    result[id]={lanes,count:groups[id].length,low,high};
  }
  return result;
}

function marksForBar(track,part,from,end,barTicks,beatCount) {
  const drums=part==='drums';
  const exact=[], bins=new Map();
  let count=0;
  for (const pitch of track.lanes.keys()) {
    let lane;
    if (drums) {
      lane=pitch===35 || pitch===36 ? 2 : DRUM_CYMBALS.has(pitch) || pitch>=68 ? 0 : 1;
    } else {
      const range=Math.max(7,track.high-track.low);
      lane=Math.round(7*(0.5+((track.high+track.low)/2-pitch)/range));
    }
    for (const note of notesInRange(track.lanes,pitch,from,end)) {
      if (drums && note.start<from) continue;
      const start=Math.max(from,note.start);
      const mark={x:(start-from)/barTicks, lane, velocity:note.velocity,
        width:(Math.min(end,note.start+note.duration)-start)/barTicks};
      if (count<96) exact.push(mark);
      count++;
      // At overview scale, retain a real attack for each occupied time/pitch cell.
      const column=Math.floor(mark.x*Math.min(32,beatCount*(drums?4:2)));
      const cell=column*(drums?3:8)+lane;
      const old=bins.get(cell);
      if (!old || mark.velocity>old.velocity || (mark.velocity===old.velocity && mark.width>old.width)) {
        bins.set(cell,mark);
      }
    }
  }
  return count<=96 ? exact : [...bins.values()];
}

const Lane = memo(function Lane({marks,track,muted}) {
  const drums=track.id==='drums';
  return <View pointerEvents="none" style={[styles.lane,muted && styles.mutedLane]}>
    {marks.map((mark,i)=><View key={i} style={[drums?styles.hit:styles.note,{
      left:pct(mark.x), top:drums?12+mark.lane*17:8+mark.lane*6,
      width:drums?6:pct(mark.width), backgroundColor:track.color,
      opacity:.84+mark.velocity/127*.16
    }]}/>)}
  </View>;
});

function Arrow({next,disabled,onPress}) {
  const {t}=useLanguage();
  const label=next?'Следующие два такта':'Предыдущие два такта';
  return <Pressable accessibilityRole="button" accessibilityLabel={t(label)} accessibilityState={{disabled}}
    disabled={disabled} onPress={onPress} style={({pressed})=>[styles.arrow,disabled && styles.disabledArrow,pressed && styles.pressed]}>
    <Icon name={next?'chevron-forward':'chevron-back'} size={20} color={disabled?C.faint:C.actionText}/>
  </Pressable>;
}

// Each cell owns one bar and all its tracks. The native list scrolls notes and ruler together.
const TimeBar = memo(function TimeBar({bar,barTicks,beats,width,index,end,cursorPosition,cursorAtEnd,onOpenTrack,mutedParts}) {
  const {t}=useLanguage();
  const from=bar*barTicks;
  const to=Math.min(end,from+barTicks);
  const marks=useMemo(()=>tracks.map(({id})=>marksForBar(index[id],id,from,to,barTicks,beats.length)),[index,from,to,barTicks,beats]);
  const playable=from<end;
  const fraction=Math.max(0,(to-from)/barTicks);
  const cursorX=useMemo(()=>cursorPosition && Animated.multiply(cursorPosition,width),[cursorPosition,width]);
  return <View style={{width}}>
    <View style={styles.measure}>{playable && <Text accessibilityLabel={t('Такт {bar}',{bar:bar+1})} style={styles.measureNumber}>{bar+1}</Text>}</View>
    <View style={styles.body}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {beats.map(beat=><View key={beat} style={[styles.gridLine,beat===0 && styles.measureLine,{left:pct(beat/beats.length)}]}/>)}
      </View>
      {tracks.map((track,i)=><Pressable key={track.id} accessibilityRole="button"
        accessibilityLabel={t('{part}, такт {bar}',{part:t(track.label),bar:bar+1})} accessible={playable} disabled={!playable}
        onPress={()=>onOpenTrack(track.id,bar)} style={({pressed})=>[styles.track,pressed && styles.pressed]}>
        <Lane track={track} marks={marks[i]} muted={mutedParts.includes(track.id)}/>
      </Pressable>)}
      {fraction<1 && <View pointerEvents="none" style={[styles.afterEnd,{left:pct(fraction)}]}/>}
      {cursorX && <Animated.View pointerEvents="none" style={[styles.cursor,{
        marginLeft:cursorAtEnd?-2:0,transform:[{translateX:cursorX}]
      }]}/>}
    </View>
  </View>;
});

export default function ArrangementTracks({progress,timeSignature,lengthTicks,playing=false,...props}) {
  const barTicks=ticksPerBar(timeSignature);
  const beatCount=normalizeTimeSignature(timeSignature).numerator;
  const end=Math.max(0,lengthTicks);
  const tick=Number.isFinite(progress)?Math.max(0,Math.min(end,progress)):null;
  const playingBar=Math.floor(Math.max(0,Math.min(tick??0,end-1))/barTicks);
  const fraction=tick===null?0:(tick-playingBar*barTicks)/barTicks;
  const [cursorPosition]=useState(()=>new Animated.Value(fraction,{useNativeDriver}));
  useLayoutEffect(()=>{cursorPosition.setValue(fraction);},[cursorPosition,fraction]);
  return <TrackOverview {...props} barTicks={barTicks} beatCount={beatCount} end={end} playing={playing}
    playingBar={playingBar} cursorBar={tick===null?null:playingBar} cursorPosition={cursorPosition}
    atCursorEnd={tick!==null && tick===end} seekTick={playing?null:tick}/>;
}

// Audio reports move the native cursor independently. Reconcile the timeline only
// when its measure, navigation, or track content changes.
const TrackOverview=memo(function TrackOverview({notes,barTicks,beatCount,end,playing,playingBar,cursorBar,
  cursorPosition,atCursorEnd,seekTick,seekRevision,onOpenTrack,mutedParts,onTogglePart}) {
  const {language,t}=useLanguage();
  const beats=useMemo(()=>Array.from({length:beatCount},(_,i)=>i),[beatCount]);
  const index=useMemo(()=>trackIndex(notes),[notes]);
  const bars=Math.max(1,Math.ceil(end/barTicks));
  const data=useMemo(()=>Array.from({length:Math.max(bars,VISIBLE_BARS)},(_,i)=>i),[bars]);
  const maxFirst=Math.max(0,bars-VISIBLE_BARS);
  const follow=Math.min(maxFirst,Math.floor(playingBar/VISIBLE_BARS)*VISIBLE_BARS);
  const list=useRef(null);
  const position=useRef(follow);
  const layoutTarget=useRef(follow);
  const browsing=useRef(false);
  const browse=useCallback(()=>{browsing.current=true;},[]);
  const [barWidth,setBarWidth]=useState(0);
  const [view,setView]=useState({first:follow,atStart:follow===0,atEnd:follow===maxFirst});

  const recordPosition=useCallback(value=>{
    const next=Math.max(0,Math.min(maxFirst,value));
    position.current=next;
    const first=Math.floor(next+.001),atStart=next<.001,atEnd=next>maxFirst-.001;
    setView(old=>old.first===first && old.atStart===atStart && old.atEnd===atEnd ? old : {first,atStart,atEnd});
  },[maxFirst]);

  const goTo=useCallback((value,animated=false)=>{
    recordPosition(value);
    if (barWidth) list.current?.scrollToOffset({offset:position.current*barWidth,animated});
  },[barWidth,recordPosition]);

  useEffect(()=>{
    if (Platform.OS!=='web' || !barWidth) return;
    const node=list.current?.getScrollableNode();
    if (node) return bindArrangementScroll(node,browse);
  },[barWidth,browse]);

  // Dragging, wheeling and the arrows let the user browse while the song
  // keeps playing. An explicit transport or project change resumes following.
  const previous=useRef({notes,end,playing,barTicks,follow,seekTick,seekRevision});
  useEffect(()=>{
    const old=previous.current;
    previous.current={notes,end,playing,barTicks,follow,seekTick,seekRevision};
    const reposition=old.notes!==notes || old.end!==end || old.barTicks!==barTicks ||
      old.seekRevision!==seekRevision || (!old.playing && playing) ||
      (!playing && old.seekTick!==seekTick && (!old.playing || seekTick===null)) ||
      (old.playing && !playing && seekTick===null);
    if (reposition) browsing.current=false;
    else if (!playing || old.follow===follow || browsing.current) return;
    if (layoutTarget.current!==null) layoutTarget.current=follow;
    goTo(follow);
  },[notes,end,playing,barTicks,follow,seekTick,seekRevision,goTo]);

  function page(direction) {
    browse();
    goTo(position.current+direction*VISIBLE_BARS,true);
  }

  function measure(event) {
    const width=event.nativeEvent.layout.width/VISIBLE_BARS;
    if (width<=0 || width===barWidth) return;
    layoutTarget.current=position.current;
    setBarWidth(width);
  }

  return <View style={styles.panel}>
    <View style={styles.sidebar}>
      <View style={styles.arrows}>
        <Arrow disabled={view.atStart} onPress={()=>page(-1)}/>
        <Arrow next disabled={view.atEnd} onPress={()=>page(1)}/>
      </View>
      {tracks.map(track=>{
        const audible=!mutedParts.includes(track.id);
        return <View key={track.id} style={[styles.track,styles.trackLabel]}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel={t('Звук дорожки «{part}»',{part:t(track.label)})}
            accessibilityState={{checked:audible}} onPress={()=>onTogglePart(track.id)}
            style={({pressed})=>[styles.trackCheck,pressed && styles.pressed]}>
            <Icon name={audible?'checkbox':'square-outline'} size={21} color={audible?track.color:C.faint}/>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('Редактировать: {part}',{part:t(track.label)})}
            accessibilityHint={t('{notes}. Открыть редактор с такта {bar}',{notes:noteCountLabel(language,t,index[track.id].count),bar:view.first+1})}
            onPress={()=>onOpenTrack(track.id,Math.floor(position.current+.001))}
            style={({pressed})=>[styles.trackOpen,pressed && styles.pressed]}>
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.name,{color:audible?track.color:C.faint}]}>{t(track.label)}</Text>
            <Text numberOfLines={1} style={styles.count}>{noteCountLabel(language,t,index[track.id].count)}</Text>
          </Pressable>
        </View>;
      })}
    </View>
    <View style={styles.viewport} onLayout={measure}>
      {barWidth>0 && <FlatList key={barWidth} ref={list} nativeID="midi8-arrangement-bars" horizontal data={data}
        directionalLockEnabled nestedScrollEnabled bounces={false} showsHorizontalScrollIndicator={Platform.OS!=='web'}
        getItemLayout={(_,i)=>({length:barWidth,offset:i*barWidth,index:i})} keyExtractor={String}
        initialNumToRender={4} maxToRenderPerBatch={8} windowSize={7} scrollEventThrottle={16}
        onContentSizeChange={()=>{
          if (layoutTarget.current===null) return;
          const target=layoutTarget.current;
          layoutTarget.current=null;
          goTo(target);
        }}
        onScroll={event=>{
          if (layoutTarget.current===null) recordPosition(event.nativeEvent.contentOffset.x/barWidth);
        }}
        onScrollBeginDrag={browse}
        renderItem={({item})=><TimeBar bar={item} barTicks={barTicks} beats={beats} width={barWidth} index={index} end={end}
          cursorPosition={item===cursorBar?cursorPosition:null} cursorAtEnd={atCursorEnd && item===cursorBar}
          onOpenTrack={onOpenTrack} mutedParts={mutedParts}/>}
      />}
    </View>
  </View>;
});

const styles=StyleSheet.create({
  panel:{flexDirection:'row',overflow:'hidden',borderRadius:15,borderWidth:1,borderColor:C.border},
  sidebar:{width:LABEL_WIDTH},viewport:{flex:1,overflow:'hidden'},
  arrows:{height:RULER_HEIGHT,flexDirection:'row',alignItems:'center',justifyContent:'center',backgroundColor:C.raised},
  arrow:{width:44,minHeight:44,alignItems:'center',justifyContent:'center'},disabledArrow:{opacity:.45},
  measure:{height:RULER_HEIGHT,backgroundColor:C.accentPanel,justifyContent:'center',paddingHorizontal:7,borderLeftWidth:1,borderLeftColor:C.border},
  measureNumber:{fontSize:21,fontWeight:'700',color:C.white,fontVariant:['tabular-nums']},
  body:{backgroundColor:C.bg+'c7'},
  gridLine:{position:'absolute',top:0,bottom:0,width:StyleSheet.hairlineWidth,backgroundColor:C.border},
  measureLine:{width:1,backgroundColor:C.fieldBorder},
  afterEnd:{position:'absolute',top:0,bottom:0,right:0,backgroundColor:C.actionInk,
    borderLeftWidth:1,borderLeftColor:C.border},
  track:{height:ROW_HEIGHT,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  trackLabel:{flexDirection:'row',backgroundColor:C.panel},
  trackCheck:{width:31,paddingLeft:4,alignItems:'flex-start',justifyContent:'center'},
  trackOpen:{flex:1,justifyContent:'center',gap:3,paddingRight:2},
  name:{fontSize:14,fontWeight:'700'},count:{fontSize:11,color:C.muted},
  mutedLane:{opacity:.35},
  lane:{flex:1,overflow:'hidden'},hit:{position:'absolute',height:6,borderRadius:3},
  note:{position:'absolute',height:4,minWidth:2,borderRadius:2},
  cursor:{position:'absolute',left:0,width:2,top:0,bottom:0,backgroundColor:C.rose},
  pressed:{opacity:.74}
});
