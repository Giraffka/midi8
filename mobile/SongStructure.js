import {HeadingText} from './headingFonts';
import React, {useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {PPQ} from './engine';
import {ticksPerBar,maxProjectTicks} from './meter';
import {BarCountPicker,readBarCount} from './MusicalTiming';
import {SECTION_TYPES,appendSongSection} from './songSections';
import {useLanguage} from './language';
import {Action,Choice,Field,Icon,C,s} from './ui';

const verse=SECTION_TYPES.find(item=>item.id==='verse');
const insertBetweenBars=type=>type.id==='verse' || type.id==='chorus';

function timeAt(tick,bpm) {
  const seconds=Math.floor(tick*60/(bpm*PPQ));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

export default function SongStructure({project,playhead=0,onChange,onSeek}) {
  const {t}=useLanguage();
  const [open,setOpen]=useState(false), [kind,setKind]=useState(verse);
  const [lengthText,setLengthText]=useState(String(verse.defaultBars)), [position,setPosition]=useState('end');
  const [barText,setBarText]=useState('');
  const [error,setError]=useState('');
  const sections=project.sections??[];
  const barTicks=ticksPerBar(project.timeSignature);
  const available=Math.floor((maxProjectTicks(project.timeSignature)-project.lengthTicks)/barTicks);
  const bars=readBarCount(lengthText,available);
  const barCount=Math.ceil(project.lengthTicks/barTicks);
  const beforeBar=Number(barText);
  const atBar=insertBetweenBars(kind);
  const validBar=/^\d+$/.test(barText) && Number.isSafeInteger(beforeBar) && beforeBar>=2 && beforeBar<=barCount;

  function suggestBar(type) {
    if (barCount<2) return '';
    const currentBar=1+Math.floor(playhead/barTicks);
    const previous=(type.id==='chorus' && sections.find(section=>section.type==='verse')) ||
      sections.find(section=>section.type==='intro' && section.start===0);
    const fallback=previous?1+Math.ceil((previous.start+previous.lengthTicks)/barTicks):1+Math.floor(barCount/2);
    return String(Math.max(2,Math.min(barCount,currentBar>1?currentBar:fallback)));
  }

  function select(type) {
    setKind(type);setLengthText(String(type.defaultBars));setPosition(type.id==='intro'?'start':'end');setError('');
    if (insertBetweenBars(type)) setBarText(suggestBar(type));
  }
  function insert() {
    try {
      if (!bars) return;
      const next=appendSongSection(project,kind.id,bars,atBar?{beforeBar}:position);
      onChange(next);setError('');setOpen(false);
    } catch (e) {setError(e.message);}
  }

  return <View style={styles.box}>
    <View style={s.between}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Структура')}</HeadingText>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:open}}
        onPress={()=>{if (!open && atBar) setBarText(suggestBar(kind));setOpen(!open);setError('');}} style={({pressed})=>[styles.toggle,pressed && s.pressed]}>
        <Icon name={open?'close':'add'} size={19} color={C.actionText}/>
        <Text style={styles.toggleText}>{t(open?'Закрыть':'Добавить часть')}</Text>
      </Pressable>
    </View>
    {sections.length>0 && <FlatList horizontal data={sections} keyExtractor={item=>String(item.start)}
      contentContainerStyle={styles.markers} showsHorizontalScrollIndicator={false} renderItem={({item})=>{
        const name=t(item.label),time=timeAt(item.start,project.bpm);
        return <Pressable accessibilityRole="button"
          accessibilityLabel={t('Перейти к части {name}, {time}',{name,time})} onPress={()=>onSeek(item.start)}
          style={({pressed})=>[styles.marker,pressed && s.pressed]}>
          <Text style={styles.markerName}>{name}</Text><Text style={s.small}>{time}</Text>
        </Pressable>;
      }}/>}
    {open && <>
      <Field label="Часть"><View style={s.wrap}>{SECTION_TYPES.map(item=>
        <Choice key={item.id} label={item.label} selected={kind.id===item.id} onPress={()=>select(item)}/>
      )}</View></Field>
      <Field label="Длина в тактах">
        <BarCountPicker value={lengthText} max={available} onChange={setLengthText}/>
      </Field>
      {atBar?<Field label="Перед тактом">
        {barCount<2?<Text style={s.small}>{t('Для вставки между тактами нужно хотя бы два такта.')}</Text>:
          <View style={s.row}>
            <TextInput accessibilityLabel={t('Перед тактом')} value={barText} selectTextOnFocus keyboardType="number-pad"
              onChangeText={setBarText} style={[s.input,styles.barInput]}/>
            <Text style={s.small}>{t('от 2 до {max}',{max:barCount})}</Text>
          </View>
        }
      </Field>:<Field label="Куда вставить"><View style={s.wrap}>
        <Choice label="В начало" selected={position==='start'} onPress={()=>setPosition('start')}/>
        <Choice label="В конец" selected={position==='end'} onPress={()=>setPosition('end')}/>
      </View></Field>}
      <Action primary icon="add" label="Вставить часть" disabled={!bars || (atBar && !validBar)} onPress={insert}/>
      {!!error && <Text accessibilityRole="alert" style={s.body}>{t(error)}</Text>}
    </>}
  </View>;
}

const styles=StyleSheet.create({
  barInput:{width:76,textAlign:'center',fontVariant:['tabular-nums']},
  box:{gap:12},toggle:{minHeight:44,flexDirection:'row',alignItems:'center',gap:4,paddingHorizontal:4},
  toggleText:{color:C.actionText,fontSize:14,fontWeight:'700'},markers:{gap:8},
  marker:{minHeight:46,justifyContent:'center',paddingHorizontal:12,paddingVertical:5,borderLeftWidth:3,
    borderLeftColor:C.rose,borderRadius:6,backgroundColor:C.panel},
  markerName:{color:C.white,fontSize:14,fontWeight:'600'}
});
