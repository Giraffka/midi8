import {HeadingText} from './headingFonts';
import {useLanguage} from './language';
import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {FlatList, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {noteCountLabel} from './secondaryTranslations';
import {Action, C, Icon, s, tracks} from './ui';

const destinations=new Map(tracks.map(track=>[track.id,track]));
const skip={id:null,label:'Пропустить',icon:'remove-circle-outline',color:C.muted};

function assignment(source,changes) {
  if (changes.has(source)) return changes.get(source);
  return destinations.has(source.suggestedPart) ? source.suggestedPart : undefined;
}

const SourceRow=memo(function SourceRow({source,index,value,expanded,disabled,onToggle,onSelect}) {
  const {language,t}=useLanguage();
  const part=destinations.get(value);
  const inferred=source.trackNumber!=null && !source.trackName && !source.instrumentName && source.name==='Дорожка '+source.trackNumber;
  const name=source.name && !inferred ? source.name : t('Дорожка {number}',{number:source.trackNumber??(index+1)});
  const description=[t('Канал {number}',{number:source.channel})];
  if (source.program!=null) description.push(t('Программа {number}',{number:source.program+1}));
  description.push(noteCountLabel(language,t,source.noteCount));
  const metadata=description.join(' · ');
  const target=t(part?.label ?? (value===null?'Пропущено':'Выбрать партию'));

  return <View style={styles.card}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded,disabled}} disabled={disabled}
      accessibilityLabel={[name,metadata,target].join(', ')}
      onPress={()=>onToggle(source)} style={({pressed})=>[styles.summary,pressed && s.pressed]}>
      <Text style={styles.name}>{name}</Text>
      <Text style={s.small}>{metadata}</Text>
      <View style={styles.destination}>
        <Icon name={part?.icon ?? (value===null?skip.icon:'list-outline')} size={18} color={part?.color ?? C.muted}/>
        <Text style={[styles.target,{color:part?.color ?? (value===null?C.muted:C.actionText)}]}>{target}</Text>
        <Icon name={expanded?'chevron-up':'chevron-down'} size={16} color={C.muted}/>
      </View>
    </Pressable>
    {expanded && <View accessibilityRole="radiogroup" style={styles.choices}>
      {[...tracks,skip].map(option=>{
        const checked=option.id===value;
        return <Pressable key={option.id??'skip'} accessibilityRole="radio" accessibilityLabel={t(option.label)}
          accessibilityState={{checked,disabled}} disabled={disabled} onPress={()=>onSelect(source,option.id)}
          style={({pressed})=>[styles.option,checked && styles.checked,pressed && s.pressed]}>
          <Icon name={option.icon} size={17} color={option.color}/>
          <Text style={styles.optionName}>{t(option.label)}</Text>
          {checked && <Icon name="checkmark" size={17} color={C.actionText}/>}
        </Pressable>;
      })}
    </View>}
  </View>;
});

function MappingForm({inspection,onConfirm,onCancel,busy=false}) {
  const {t}=useLanguage();
  const {sources}=inspection;
  // Key edits by source object, so matching IDs in a newly picked file cannot inherit them.
  const [changes,setChanges]=useState(()=>new Map());
  const [expanded,setExpanded]=useState(null);
  const confirming=useRef(false);
  useEffect(()=>{
    setChanges(new Map());
    setExpanded(null);
  },[sources]);
  const toggle=useCallback(source=>setExpanded(open=>open===source?null:source),[]);
  const select=useCallback((source,value)=>{
    setChanges(old=>new Map(old).set(source,value));
    setExpanded(null);
  },[]);
  const {pending,assigned}=useMemo(()=>{
    let pending=0,assigned=0;
    for (const source of sources) {
      const value=assignment(source,changes);
      if (value===undefined) pending++;
      else if (value!==null) assigned++;
    }
    return {pending,assigned};
  },[sources,changes]);
  function skipPending() {
    setChanges(old=>{
      const next=new Map(old);
      for (const source of sources) {
        if (assignment(source,old)===undefined) next.set(source,null);
      }
      return next;
    });
    setExpanded(null);
  }
  async function confirm() {
    if (busy || confirming.current || pending || !assigned) return;
    confirming.current=true;
    try {
      await onConfirm(Object.fromEntries(sources.map(source=>[source.id,assignment(source,changes)])));
    } finally {
      confirming.current=false;
    }
  }
  const cancel=()=>{if (!busy && !confirming.current) onCancel();};

  return <Modal visible animationType="slide" presentationStyle="fullScreen"
    statusBarTranslucent navigationBarTranslucent onRequestClose={cancel}>
    <SafeAreaProvider><SafeAreaView style={s.safe} edges={['top','right','bottom','left']}>
      <View style={styles.heading}><HeadingText accessibilityRole="header" style={s.h2}>{t('Импорт MIDI')}</HeadingText></View>
      <FlatList style={styles.list} contentContainerStyle={styles.content} data={sources}
        initialNumToRender={6} maxToRenderPerBatch={8} windowSize={7} keyboardShouldPersistTaps="handled"
        keyExtractor={source=>String(source.id)}
        ListHeaderComponent={sources.length ? <Text style={s.body}>{t('Проверьте, в какую партию попадёт каждый источник. Источники с одной и той же партией объединятся.')}</Text> : null}
        ListEmptyComponent={<Text style={s.body}>{t('В файле нет дорожек с нотами.')}</Text>}
        renderItem={({item,index})=><SourceRow source={item} index={index} value={assignment(item,changes)}
          expanded={expanded===item} disabled={busy} onToggle={toggle} onSelect={select}/>}
      />
      <View style={styles.footer}>
        {pending>0 && <View style={styles.pending}>
          <Text accessibilityLiveRegion="polite" style={s.small}>{t('Без назначения · {count}',{count:pending})}</Text>
          {pending>1 && <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{disabled:busy}} onPress={skipPending}
            style={({pressed})=>[styles.skipAll,pressed && s.pressed]}>
            <Text style={styles.skipText}>{t('Пропустить оставшиеся')}</Text>
          </Pressable>}
        </View>}
        {sources.length>0 && !pending && !assigned &&
          <Text accessibilityLiveRegion="polite" style={s.small}>{t('Выберите хотя бы одну партию.')}</Text>}
        <View style={styles.buttons}>
          <Action compact label="Отмена" disabled={busy} onPress={cancel}/>
          <View style={styles.confirm}><Action primary label={busy?'Сохраняем…':'Сохранить и открыть'} icon="folder-open-outline"
            disabled={busy || !!pending || !assigned} onPress={confirm}/></View>
        </View>
      </View>
    </SafeAreaView></SafeAreaProvider>
  </Modal>;
}

export default function MidiImportPanel(props) {
  return props.inspection ? <MappingForm {...props}/> : null;
}

const styles=StyleSheet.create({
  heading:{paddingHorizontal:19,paddingVertical:14,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:C.border},
  list:{flex:1},content:{padding:16,gap:10,paddingBottom:22},
  card:{borderRadius:12,borderWidth:1,borderColor:C.border,backgroundColor:C.panel,overflow:'hidden'},
  summary:{paddingHorizontal:13,paddingVertical:10,gap:4},
  name:{color:C.white,fontSize:16,lineHeight:21,fontWeight:'700'},
  destination:{flexDirection:'row',alignItems:'center',gap:7,paddingTop:3},
  target:{flex:1,fontSize:14,fontWeight:'600'},
  choices:{flexDirection:'row',flexWrap:'wrap',gap:6,padding:10,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  option:{flexGrow:1,flexBasis:'45%',minHeight:44,borderWidth:1,borderColor:C.border,borderRadius:8,
    flexDirection:'row',alignItems:'center',gap:6,backgroundColor:C.raised,paddingVertical:7,paddingHorizontal:8},
  checked:{borderColor:C.actionText},optionName:{flex:1,color:C.white,fontSize:14,fontWeight:'600'},
  footer:{paddingHorizontal:16,paddingVertical:10,gap:6,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  pending:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:4,flexWrap:'wrap'},
  skipAll:{minHeight:44,justifyContent:'center'},skipText:{color:C.actionText,fontSize:14,fontWeight:'600'},
  buttons:{flexDirection:'row',alignItems:'stretch',gap:8},confirm:{flex:1}
});
