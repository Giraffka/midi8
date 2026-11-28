import {HeadingText} from './headingFonts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, BackHandler, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable,
  ScrollView, StatusBar, StyleSheet, Text, TextInput, View
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { ARRANGEMENT_MODEL, BAR_TICKS, GENRES, KEY_NAMES as keyNames, MAX_BARS, MAX_NOTES, PPQ, arrangementLength, formatArrangementPrompt, getGenre, generateArrangement, maxDurationSeconds, repeatPhrase, requestArrangement } from './engine';
import { pausePlayback, playArrangement, resumePlayback, setPlaybackPart, setPlaybackMuted, stopPlayback } from './playback';
import TrackEditor from './TrackEditor';
import ArrangementTracks from './ArrangementTracks';
import SongStructure from './SongStructure';
import {DurationPicker,MeterPicker,parseMeter,readBarCount} from './MusicalTiming';
import {normalizeTimeSignature,ticksPerBar,ticksPerBeat,maxProjectTicks} from './meter';
import {SECTION_TYPES,projectSections,mergeLayerSections} from './sectionMarkers';
import {arrangeGeneratedSections} from './generatedSections';
import {rollGenre} from './randomGenre';
import {layerNotes} from './layerNotes';
import MidiFiles from './MidiFiles';
import Settings from './Settings';
import {LanguageProvider,useLanguage} from './language';
import PlaybackSlider from './PlaybackSlider';
import StringsMark from './StringsMark';
import PromptDictation from './PromptDictation';
import {showOpenAiLimitAlert} from './openAiLimitAlert';
import {translateStudioMessage} from './studioTranslations';
import { C, Icon, Action, Choice, Heading, Field, tracks, s } from './ui';

const defaultGenre=GENRES[0];
const promptLimit=1800;
const initialSettings = {genre:defaultGenre.id,key:9,mode:'minor',bars:4,bpm:defaultGenre.bpm};
const tabs = [
  {id:'studio',label:'Студия',icon:'albums-outline'},
  {id:'generate',label:'Генератор',icon:'options-outline'},
  {id:'files',label:'Файлы',icon:'folder-outline'},
  {id:'settings',label:'Настройки',icon:'settings-outline'}
];
const noteEnd = notes => notes.reduce((end,n)=>Math.max(end,n.start+n.duration),0);
const barCount = (lengthTicks,signature) => Math.max(1,Math.ceil(lengthTicks/ticksPerBar(signature)));
const credentialName='struny.openai.personal.v1';
const apiKeysUrl='https://platform.openai.com/api-keys';
const totalTime = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
const genreName = id => id==='custom'?'По промпту':getGenre(id)?.label ?? 'Импорт MIDI';
const keyName = (p,t) => t(keyNames[p.key])+' '+t(p.mode==='minor'?'минор':'мажор');
const projectFile = () => new File(Paths.document,'struny-project-v1.json');

function freshProject() {
  const music=generateArrangement({...initialSettings,durationMinutes:4});
  return {...initialSettings,...music,bars:barCount(music.lengthTicks)};
}
function readProject() {
  try {
    const file=projectFile();
    if (file.exists) {
      const saved=JSON.parse(file.textSync());
      if ([1,2].includes(saved.version) && Array.isArray(saved.notes) && saved.notes.length<=MAX_NOTES &&
          Number.isFinite(saved.bpm) && saved.bpm>=4 && saved.bpm<=999 &&
          saved.notes.every(n=>tracks.some(t=>t.id===n.part) && Number.isInteger(n.pitch) &&
            n.pitch>=0 && n.pitch<=127 && n.start>=0 && n.duration>0 && n.start+n.duration<=MAX_BARS*BAR_TICKS)) {
        const signature=normalizeTimeSignature(saved.timeSignature);
        const end=noteEnd(saved.notes);
        const lengthTicks=Math.max(end,Number.isInteger(saved.lengthTicks)?saved.lengthTicks:(saved.bars || 1)*ticksPerBar(signature));
        if (lengthTicks>maxProjectTicks(signature)) return freshProject();
        return {title:typeof saved.title==='string'?saved.title:undefined,
          originalLibraryId:typeof saved.originalLibraryId==='string'?saved.originalLibraryId:undefined,
          originalName:typeof saved.originalName==='string'?saved.originalName:undefined,
          genre:saved.genre,key:saved.key,mode:saved.mode,bpm:saved.bpm,notes:saved.notes,
          timeSignature:signature,lengthTicks,bars:barCount(lengthTicks,signature),sections:projectSections(saved.sections,lengthTicks)};
      }
    }
  } catch {}
  return freshProject();
}

function maskApiKey(value) {
  const key=value.trim();
  const prefix=key.startsWith('sk-') ? 'sk-' : '';
  const suffix=key.length>prefix.length+4 ? key.slice(-4) : '';
  return prefix+'••••'+suffix;
}

function ApiKeyField({value,onChange,showMask}) {
  const {t}=useLanguage();
  const key=value.trim();
  const [feedback,setFeedback]=useState('');
  const [manual,setManual]=useState(false);
  const pasteRevision=useRef(0);
  const feedbackTimer=useRef(null);
  useEffect(()=>()=>{pasteRevision.current++;clearTimeout(feedbackTimer.current);},[]);

  function updateValue(text,pasted) {
    pasteRevision.current++;
    clearTimeout(feedbackTimer.current);
    const next=pasted ? text.trim() : text;
    if (pasted && !next) {
      setFeedback('В буфере нет текста. Скопируйте ключ и нажмите «Вставить» ещё раз.');
      return;
    }
    if (next.includes('…') || next.includes('...') || next.includes('••')) {
      setFeedback('Скопируйте полный ключ при создании в OpenAI. В списке ключей видна сокращённая версия.');
      return;
    }
    onChange(next);
    if (!pasted) {setFeedback('');return;}
    Keyboard.dismiss();
    setFeedback(next===key ? 'В буфере тот же ключ.' : key ? 'Ключ заменён.' : 'Ключ вставлен.');
    feedbackTimer.current=setTimeout(()=>setFeedback(''),4000);
  }

  async function pasteFromClipboard() {
    Keyboard.dismiss();
    clearTimeout(feedbackTimer.current);
    const revision=++pasteRevision.current;
    try {
      const text=await Clipboard.getStringAsync();
      if (revision===pasteRevision.current) updateValue(text,true);
    } catch {
      if (revision===pasteRevision.current) {
        setFeedback(Clipboard.isPasteButtonAvailable
          ? 'Для системной вставки нажмите значок буфера слева от «Вставить».'
          : 'Нет доступа к буферу обмена. Разрешите вставку или введите ключ вручную.');
      }
    }
  }

  return <View style={styles.keyFields}>
    {showMask && <Text style={s.body}>{key ? maskApiKey(key) : t('Ключ не введён')}</Text>}
    <View style={s.wrap}>
      {Clipboard.isPasteButtonAvailable
        ? <View style={styles.pasteGroup}>
            <Clipboard.ClipboardPasteButton accessibilityLabel={t('Системная вставка ключа')}
              acceptedContentTypes={['plain-text']} displayMode="iconOnly" cornerStyle="medium"
              foregroundColor={C.actionInk} backgroundColor={C.action} style={styles.systemPaste}
              onPress={data=>updateValue(data.type==='text' && typeof data.text==='string' ? data.text : '',true)}/>
            <Pressable accessibilityRole="button" accessibilityLabel={t('Вставить ключ')} onPress={pasteFromClipboard}
              style={({pressed})=>[styles.pasteWord,pressed && s.pressed]}>
              <Text style={styles.pasteLabel}>{t('Вставить')}</Text>
            </Pressable>
          </View>
        : <Pressable accessibilityRole="button" accessibilityLabel={t('Вставить ключ')} onPress={pasteFromClipboard}
            style={({pressed})=>[styles.pasteButton,pressed && s.pressed]}>
            <Icon name="clipboard-outline" size={20} color={C.actionInk}/>
            <Text style={styles.pasteLabel}>{t('Вставить')}</Text>
          </Pressable>}
      {!manual && <Pressable accessibilityRole="button" style={styles.manualKey}
        onPress={()=>{pasteRevision.current++;setManual(true);}}>
        <Text style={styles.manualKeyLabel}>{t('Ввести вручную')}</Text>
      </Pressable>}
    </View>
    {manual && <TextInput value={value} onChangeText={text=>updateValue(text,false)} autoFocus
      accessibilityLabel={t('Ваш ключ OpenAI API')} secureTextEntry autoCapitalize="none"
      autoCorrect={false} autoComplete="off" textContentType="none" importantForAutofill="no"
      smartInsertDelete={false} spellCheck={false} placeholder="sk-…" placeholderTextColor={C.faint} style={s.input}/>}
    {!!feedback && <Text accessibilityLiveRegion="polite" style={s.small}>{t(feedback)}</Text>}
  </View>;
}

const genreFromPrompt={id:null,label:'Из описания'};
const promptGenres=[genreFromPrompt,...GENRES];

function GenrePicker({value,fromPrompt,onSelect}) {
  const {t}=useLanguage();
  const [expanded,setExpanded]=useState(false);
  const current=getGenre(value)??genreFromPrompt;
  const toggleText=expanded?'Свернуть':'Показать ещё';
  return <Field label="Жанр">
    <Pressable accessibilityRole="button" accessibilityLabel={t('Жанр, {name}. {action}',{name:t(current.label),action:t(toggleText)})}
      accessibilityState={{expanded}} onPress={()=>setExpanded(open=>!open)}
      style={({pressed})=>[generatorStyles.genreToggle,pressed && s.pressed]}>
      <Text style={[generatorStyles.genreName,{flex:1}]}>{t(current.label)}</Text>
      <Text style={generatorStyles.toggleText}>{t(toggleText)}</Text>
      <Icon name={expanded?'chevron-up':'chevron-down'} size={17} color={C.mist}/>
    </Pressable>
    {expanded && <View accessibilityRole="radiogroup" accessibilityLabel={t('Жанры')} style={generatorStyles.grid}>
      {(fromPrompt?promptGenres:GENRES).map(genre=>{
        const active=current.id===genre.id;
        return <Pressable key={genre.id??'auto'} accessibilityRole="radio"
          accessibilityLabel={fromPrompt?t(genre.label):t(genre.label)+', '+genre.bpm+' BPM'}
          accessibilityState={{checked:active}} onPress={()=>{onSelect(genre);setExpanded(false);}}
          style={({pressed})=>[generatorStyles.genre,active && generatorStyles.genreActive,pressed && s.pressed]}>
          <Text style={[generatorStyles.genreName,active && generatorStyles.genreNameActive]}>{t(genre.label)}</Text>
          {!fromPrompt && <Text style={generatorStyles.genreTempo}>{genre.bpm} BPM</Text>}
        </Pressable>;
      })}
    </View>}
  </Field>;
}

function Generator({initial,instruments:genreInstruments,setInstruments:setGenreInstruments,sectionTypes:genreSections,setSectionTypes:setGenreSections,timing:genreTiming,setTiming:setGenreTiming,apiKey,setApiKey,hasStoredKey,keySaved,keyStorageBusy,saveKey,forgetKey,onGenerate,busy,onCancel,beforeRecording}) {
  const {t}=useLanguage();
  const [kind,setKind]=useState('genre');
  const isPrompt=kind==='prompt';
  const [promptInstruments,setPromptInstruments]=useState([]);
  const [promptSections,setPromptSections]=useState([]);
  const [promptTiming,setPromptTiming]=useState({choice:null,minutes:'',seconds:'',bars:null,meter:''});
  const instruments=isPrompt?promptInstruments:genreInstruments;
  const setInstruments=isPrompt?setPromptInstruments:setGenreInstruments;
  const sectionTypes=isPrompt?promptSections:genreSections;
  const setSectionTypes=isPrompt?setPromptSections:setGenreSections;
  const timing=isPrompt?promptTiming:genreTiming;
  const setTiming=isPrompt?setPromptTiming:setGenreTiming;
  const [savedKeyOpen,setSavedKeyOpen]=useState(false);
  const keyPanelOpen=!keySaved || savedKeyOpen;
  const initialGenre=GENRES.find(g=>g.id===initial.genre);
  const [form,setForm]=useState({key:initial.key,mode:initial.mode,genre:(initialGenre??defaultGenre).id});
  const initialMeter=normalizeTimeSignature(initial.timeSignature);
  const meterText=timing.meter??(initialMeter.numerator+'/'+initialMeter.denominator);
  const timeSignature=parseMeter(meterText);
  const meterValid=timeSignature!==null || (isPrompt && !meterText);
  const maxBars=timeSignature?Math.floor(maxProjectTicks(timeSignature)/ticksPerBar(timeSignature)):MAX_BARS;
  const barText=String(timing.bars??(!isPrompt && [1,2,4,8,16].includes(initial.bars)?initial.bars:4));
  const bars=readBarCount(barText,maxBars);
  const [prompt,setPrompt]=useState('');
  const [dictating,setDictating]=useState(false);
  const [musicSettings,setMusicSettings]=useState(false);
  const [showRequest,setShowRequest]=useState(false);
  const [promptParameters,setPromptParameters]=useState({});
  const [tempo,setTempo]=useState(String(initialGenre || initial.genre==='imported' ? initial.bpm : defaultGenre.bpm));
  const {choice:durationChoice,minutes:minuteText,seconds:secondText}=timing;
  const minutes=typeof durationChoice==='number'?durationChoice:null;
  const customTime=durationChoice==='custom';
  const seconds=customTime?Number(minuteText)*60+Number(secondText):null;
  let timeError=null;
  if (customTime) {
    if (!/^\d*$/.test(minuteText) || !/^\d*$/.test(secondText) || Number(secondText)>59) {
      timeError='Введите неотрицательные целые числа. Секунды — от 0 до 59.';
    } else if (!Number.isSafeInteger(seconds) || seconds<1) {
      timeError='Укажите длительность в целых секундах, не меньше одной секунды.';
    }
  }
  const change=(key,value)=>setForm(prev=>({...prev,[key]:value}));
  function toggleSection(id) {
    setSectionTypes(current=>current.includes(id)
      ?current.filter(type=>type!==id)
      :SECTION_TYPES.filter(type=>type.id===id || current.includes(type.id)).map(type=>type.id));
  }
  const selected=isPrompt?promptParameters:form;
  function changePromptParameter(name,value) {
    setPromptParameters(prev=>{
      const next={...prev};
      if (value==null) delete next[name];
      else next[name]=value;
      return next;
    });
  }
  const chooseMusic=isPrompt?changePromptParameter:change;
  const autoChoice=name=>isPrompt && <Choice label="Из описания" selected={promptParameters[name]==null}
    onPress={()=>changePromptParameter(name,null)}/>;
  const manualSummary=[
    getGenre(promptParameters.genre)?.label,keyNames[promptParameters.key],
    {minor:'Минор',major:'Мажор'}[promptParameters.mode],
    promptParameters.bpm && promptParameters.bpm+' BPM'
  ].filter(Boolean).map(value=>t(value)).join(' · ');
  const submit = placement=>{
    const append=placement==='end',layer=placement==='layer',keepProject=append || layer;
    const tempoText=isPrompt?promptParameters.bpm:tempo;
    const bpm=keepProject?initial.bpm:tempoText==null?null:Number(tempoText);
    if (!keepProject && bpm!==null && (!Number.isInteger(bpm) || bpm<30 || bpm>300)) return Alert.alert(t('Темп'),t('Введите число от 30 до 300 BPM.'));
    if ((!isPrompt && !instruments.length) || !meterValid || (durationChoice==='bars' && !bars)) return;
    const activeMeter=keepProject?initialMeter:timeSignature;
    if (timeError) return Alert.alert(t('Продолжительность'),t(timeError));
    if (customTime || minutes!=null) {
      const referenceBpm=bpm??30;
      const maxSeconds=maxDurationSeconds(referenceBpm,append?initial.lengthTicks:0,activeMeter);
      if ((seconds??minutes*60)>maxSeconds) return Alert.alert(t('Продолжительность'),t(
        append?'При {bpm} BPM в проект можно добавить до {time} (мин:сек).'
          :'При {bpm} BPM максимальная длительность — {time} (мин:сек).',
        {bpm:referenceBpm,time:totalTime(maxSeconds)}));
    }
    if (append && durationChoice==='bars' && initial.lengthTicks+bars*ticksPerBar(activeMeter)>maxProjectTicks(activeMeter))
      return Alert.alert(t('Продолжительность'),t('В конце проекта недостаточно места для выбранной длины.'));
    const selectedBars=isPrompt && durationChoice!=='bars'?undefined:bars;
    const options={bars:selectedBars,timeSignature:activeMeter,kind,append,layer,prompt:prompt.trim(),durationMinutes:minutes,durationSeconds:seconds,instruments,sectionTypes};
    if (isPrompt) {
      const overrides={...promptParameters};
      if (bpm!==null) overrides.bpm=bpm;
      onGenerate({...options,promptParameters:overrides,inferFromPrompt:true});
    } else {
      onGenerate({...options,genre:form.genre,key:form.key,mode:form.mode,bpm});
    }
  };
  const invalidTiming=!meterValid || (durationChoice==='bars' && !bars) || !!timeError;
  const rollDisabled=busy || dictating || invalidTiming || (!isPrompt && !instruments.length);
  const generateDisabled=rollDisabled || (isPrompt && (!prompt.trim() || !apiKey.trim()));
  function rollArrangement() {
    if (rollDisabled) return;
    const rollMinutes=isPrompt && durationChoice===null?4:minutes;
    const music=rollGenre(form.genre,seconds??(rollMinutes!=null?rollMinutes*60:null),Math.random,timeSignature);
    if (!music) {
      Alert.alert(t('Продолжительность'),t('При {bpm} BPM максимальная длительность — {time} (мин:сек).',
        {bpm:30,time:totalTime(maxDurationSeconds(30,0,timeSignature))}));
      return;
    }
    Keyboard.dismiss();
    onGenerate({...music,kind:'genre',bars:bars??4,timeSignature:normalizeTimeSignature(timeSignature),durationMinutes:rollMinutes,durationSeconds:seconds,
      instruments:instruments.length?instruments:undefined,sectionTypes,append:false});
  }
  return <>
    <View style={s.between}><Heading title="Генератор"/>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Случайный аккомпанемент')}
        accessibilityHint={t('Подобрать жанр, тональность и темп')} accessibilityState={{disabled:rollDisabled}}
        disabled={rollDisabled} onPress={rollArrangement}
        style={({pressed})=>[generatorStyles.rollButton,pressed && s.pressed,rollDisabled && s.disabled]}>
        <Text style={generatorStyles.rollLabel}>{t('Рандом')}</Text>
        <View style={generatorStyles.die} pointerEvents="none">
          {[[7,7],[20,7],[13.5,13.5],[7,20],[20,20]].map(([left,top])=>
            <View key={left+'-'+top} style={[generatorStyles.pip,{left,top}]}/>)}
        </View>
      </Pressable>
    </View>
    <View accessibilityRole="tablist" style={generatorStyles.modeGroup}>
      {[['genre','По жанру','musical-notes-outline'],['prompt','По промпту','sparkles-outline']].map(([id,label,icon])=>{
        const active=kind===id;
        return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={t(label)}
          accessibilityState={{selected:active}} onPress={()=>setKind(id)}
          style={({pressed})=>[generatorStyles.mode,active && generatorStyles.modeActive,pressed && s.pressed]}>
          <Icon name={icon} size={18} color={active?C.actionInk:C.actionText}/>
          <Text style={[generatorStyles.modeText,active && generatorStyles.modeTextActive]}>{t(label)}</Text>
        </Pressable>;
      })}
    </View>
    {kind==='prompt' && <>
      <Field label="Как должен звучать аккомпанемент?">
        <TextInput accessibilityLabel={t('Описание аккомпанемента')} multiline maxLength={promptLimit} value={prompt} onChangeText={setPrompt}
          placeholder={t('Грув-метал в ми миноре, бас в унисон с бочкой, редкие аккорды клавиш…')} placeholderTextColor={C.faint}
          style={[s.input,{minHeight:100,textAlignVertical:'top'}]}/>
        <PromptDictation apiKey={apiKey} beforeRecording={beforeRecording}
          disabled={busy || (!dictating && prompt.length>=promptLimit)} onBusyChange={setDictating}
          onText={text=>setPrompt(current=>(current+(current && !/\s$/.test(current)?' ':'')+text).slice(0,promptLimit))}/>
        {prompt.length===promptLimit && <Text style={s.small}>{t('Достигнут предел в {count} символов.',{count:promptLimit})}</Text>}
        <Text style={s.small}>{t('Опишите инструменты, длительность и стиль. Параметры, выбранные вручную, имеют приоритет.')}</Text>
      </Field>
      <View style={s.panel}>
        {keySaved ? <Pressable accessibilityRole="button" accessibilityState={{expanded:keyPanelOpen}}
          accessibilityLabel={t('Сохранённый API-ключ {key}',{key:maskApiKey(apiKey)})}
          onPress={()=>setSavedKeyOpen(open=>!open)}
          style={({pressed})=>[styles.keyHeader,pressed && s.pressed]}>
          <Icon name="key-outline" size={20} color={C.actionText}/>
          <View style={styles.keySummary}><Text style={s.fieldLabel}>{t('API-ключ сохранён')}</Text>
            <Text style={s.small}>{maskApiKey(apiKey)}</Text></View>
          <Icon name={keyPanelOpen?'chevron-up':'chevron-down'} size={20} color={C.muted}/>
        </Pressable> : <Text style={s.fieldLabel}>{t('Ваш API-ключ')}</Text>}
        {keyPanelOpen && <>
        <ApiKeyField value={apiKey} showMask={!keySaved} onChange={value=>{
          setSavedKeyOpen(true);setApiKey(value);
        }}/>
        <Pressable accessibilityRole="link" accessibilityLabel={t('Получить API-ключ OpenAI')} style={s.row}
          hitSlop={6} onPress={()=>Linking.openURL(apiKeysUrl).catch(()=>Alert.alert(t('Страница OpenAI'),apiKeysUrl))}>
          <Text style={{color:C.violet,fontSize:15,textDecorationLine:'underline'}}>{t('Получить API-ключ OpenAI')}</Text>
          <Icon name="open-outline" color={C.violet} size={16}/>
        </Pressable>
        <Text style={s.small}>{t('Музыку сочиняет {model}. Запрос оплачивается с вашего API-аккаунта OpenAI.',{model:ARRANGEMENT_MODEL.label})}</Text>
        <View style={s.wrap}>
          <Action compact label={keySaved?'Сохранён на этом устройстве':'Сохранить на этом устройстве'}
            disabled={keyStorageBusy || !apiKey.trim() || keySaved} onPress={async()=>{
              if (await saveKey()) {Keyboard.dismiss();setSavedKeyOpen(false);}
            }}/>
          {hasStoredKey && <Action compact label="Удалить сохранённый ключ" disabled={keyStorageBusy} onPress={forgetKey}/>}
        </View>
        </>}
      </View>
    </>}
    <Field nativeID="midi8-instruments" label="Инструменты">
      <View style={generatorStyles.grid}>{tracks.map(track=>{
        const checked=instruments.includes(track.id);
        return <Pressable key={track.id} accessibilityRole="checkbox" accessibilityLabel={t(track.label)}
          accessibilityState={{checked}} aria-checked={checked} onPress={()=>setInstruments(current=>current.includes(track.id)
            ? current.filter(id=>id!==track.id) : [...current,track.id])}
          style={({pressed})=>[generatorStyles.instrument,checked && generatorStyles.instrumentActive,pressed && s.pressed]}>
          <Icon name={track.icon} size={18} color={checked?track.color:C.faint}/>
          <Text style={generatorStyles.instrumentName}>{t(track.label)}</Text>
          <Icon name={checked?'checkbox':'square-outline'} size={17} color={checked?C.mist:C.faint}/>
        </Pressable>;
      })}</View>
      {!isPrompt && !instruments.length && <Text accessibilityLiveRegion="polite" style={s.small}>{t('Выберите хотя бы один инструмент.')}</Text>}
    </Field>
    <DurationPicker fromPrompt={isPrompt} timing={timing} setTiming={setTiming} barText={barText} maxBars={maxBars} timeError={timeError}/>
    <MeterPicker key={kind} fromPrompt={isPrompt} value={meterText} valid={meterValid} onChange={meter=>setTiming(old=>({...old,meter}))}/>
    <Field nativeID="midi8-sections" label="Части песни">
      <View style={generatorStyles.grid}>{SECTION_TYPES.map(({id,label})=>{
        const checked=sectionTypes.includes(id);
        return <Pressable key={id} accessibilityRole="checkbox" accessibilityLabel={t(label)}
          accessibilityState={{checked}} aria-checked={checked} onPress={()=>toggleSection(id)}
          style={({pressed})=>[generatorStyles.instrument,checked && generatorStyles.instrumentActive,pressed && s.pressed]}>
          <Text style={generatorStyles.instrumentName}>{t(label)}</Text>
          <Icon name={checked?'checkbox':'square-outline'} size={17} color={checked?C.mist:C.faint}/>
        </Pressable>;
      })}</View>
    </Field>
    {kind==='prompt' && <Pressable accessibilityRole="button" accessibilityState={{expanded:musicSettings}}
      onPress={()=>setMusicSettings(v=>!v)} style={s.between}>
      <View style={{flex:1,gap:3}}><Text style={s.body}>{t('Музыкальные параметры')}</Text>
        <Text style={s.small}>{manualSummary || t('Все параметры из описания')}</Text>
      </View><Icon name={musicSettings?'chevron-up':'chevron-down'} size={18}/>
    </Pressable>}
    {(kind==='genre' || musicSettings) && <>
    <GenrePicker key={kind} value={selected.genre} fromPrompt={isPrompt} onSelect={genre=>{
      chooseMusic('genre',genre.id);
      if (!isPrompt) setTempo(String(genre.bpm));
    }}/>
    <Field label="Тональность"><View style={s.wrap}>{autoChoice('key')}{keyNames.map((name,i)=><Choice key={i} label={name}
      selected={selected.key===i} onPress={()=>chooseMusic('key',i)}/>)}</View>
      {isPrompt && <Text style={s.fieldLabel}>{t('Лад')}</Text>}
      <View style={isPrompt?s.wrap:s.row}>{autoChoice('mode')}{[['minor','Минор'],['major','Мажор']].map(([id,name])=><Choice key={id}
        label={name} selected={selected.mode===id} onPress={()=>chooseMusic('mode',id)}/>)}</View></Field>
    <Field label="Темп · BPM"><View style={s.wrap}>{autoChoice('bpm')}
      <TextInput value={isPrompt?(promptParameters.bpm??''):tempo}
        onChangeText={isPrompt?text=>changePromptParameter('bpm',text || null):setTempo}
        placeholder={isPrompt?t('BPM вручную'):undefined} placeholderTextColor={C.faint}
        keyboardType="number-pad" maxLength={3} accessibilityLabel={t('Темп в BPM')}
        style={[s.input,{width:isPrompt?136:95,textAlign:'center'}]}/>
    </View></Field>
    </>}
    {isPrompt && <>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:showRequest}} onPress={()=>setShowRequest(v=>!v)} style={s.row}>
        <Icon name={showRequest?'chevron-up':'chevron-down'} size={16} color={C.violet}/>
        <Text style={{color:C.violet}}>{t('Текст запроса')}</Text>
      </Pressable>
      {showRequest && !invalidTiming && <View style={s.panel}><Text selectable style={s.body}>{formatArrangementPrompt(prompt,promptParameters,durationChoice==='bars'?bars:undefined,minutes,instruments,seconds,sectionTypes,timeSignature) || t('Опишите аккомпанемент.')}</Text></View>}
    </>}
    <Action primary icon="sparkles-outline" label={busy?'Генерация…':'Создать аккомпанемент'}
      disabled={generateDisabled} onPress={()=>submit('new')}/>
    {busy?<Action label="Отменить запрос" onPress={onCancel}/>:<>
      <Action icon="layers-outline" label="Наложить с начала" disabled={generateDisabled} onPress={()=>submit('layer')}/>
      <Action icon="add-outline" label="Добавить в конец" disabled={generateDisabled} onPress={()=>submit('end')}/>
      <Text style={s.small}>{t('Темп и размер проекта для наложения и добавления · {bpm} BPM · {meter}',{bpm:initial.bpm,meter:initialMeter.numerator+'/'+initialMeter.denominator})}</Text>
    </>}
  </>;
}

const generatorStyles=StyleSheet.create({
  rollButton:{minHeight:44,minWidth:44,paddingHorizontal:3,flexDirection:'row',alignItems:'center',gap:8},
  rollLabel:{fontSize:13,fontWeight:'700',color:C.actionText},
  die:{width:32,height:32,borderRadius:8,backgroundColor:C.rose,transform:[{rotate:'6deg'}]},
  pip:{position:'absolute',width:5,height:5,borderRadius:3,backgroundColor:C.bg},
  modeGroup:{flexDirection:'row',alignItems:'stretch',padding:3,borderWidth:1,borderColor:C.border,
    backgroundColor:C.raised,borderRadius:15},
  mode:{flex:1,minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:7,
    paddingVertical:7,paddingHorizontal:6,borderRadius:11},
  modeActive:{backgroundColor:C.action},
  modeText:{flexShrink:1,textAlign:'center',fontSize:15,fontWeight:'700',color:C.actionText},
  modeTextActive:{color:C.actionInk},
  grid:{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',rowGap:6},
  instrument:{width:'49%',minHeight:44,paddingHorizontal:10,paddingVertical:6,gap:7,
    flexDirection:'row',alignItems:'center',borderRadius:8,borderWidth:1,borderColor:C.border,backgroundColor:C.panel},
  instrumentActive:{borderColor:C.mist,backgroundColor:C.raised},
  instrumentName:{flex:1,color:C.white,fontSize:14,fontWeight:'600'},
  genreToggle:{flexDirection:'row',alignItems:'center',minHeight:48,gap:8,paddingHorizontal:12,paddingVertical:8,
    backgroundColor:C.panel,borderWidth:1,borderColor:C.fieldBorder,borderRadius:8},
  toggleText:{color:C.mist,fontSize:13,fontWeight:'600'},
  genre:{width:'49%',minHeight:48,paddingHorizontal:9,paddingVertical:5,
    justifyContent:'center',borderRadius:8,borderWidth:1,
    borderColor:C.border,backgroundColor:C.panel},
  genreActive:{backgroundColor:C.raised,borderColor:C.action},
  genreName:{color:C.white,fontSize:14,fontWeight:'600'},
  genreNameActive:{color:C.actionText},genreTempo:{color:C.mist,fontSize:11,fontVariant:['tabular-nums']}
});

function PlaybackControls({status,onToggle,onStop,compact=false,iconsOnly=false}) {
  const {t}=useLanguage();
  const playing=status==='playing';
  const paused=status==='paused';
  const label=playing?'Пауза':paused?'Продолжить':'Слушать';
  return <View style={iconsOnly?styles.transportButtons:s.row}>
    {iconsOnly?<Pressable accessibilityRole="button" accessibilityLabel={t(label)} onPress={onToggle}
      style={({pressed})=>[styles.playIcon,pressed && s.pressed]}>
      <Icon name={playing?'pause':'play'} size={21} color={C.actionInk}/>
    </Pressable>:<Action compact={compact} primary={!compact} icon={playing?'pause':'play'} label={label} onPress={onToggle}/>}
    {(iconsOnly || status!=='stopped') && <Pressable accessibilityRole="button" accessibilityLabel={t('Стоп')}
      disabled={status==='stopped'} accessibilityState={{disabled:status==='stopped'}} onPress={onStop}
      style={({pressed})=>[styles.stopButton,status==='stopped' && s.disabled,pressed && s.pressed]}>
      <Icon name="stop" size={17}/>
    </Pressable>}
  </View>;
}

function StudioTransport({project,slider,status,onToggle,onStop,onTempo}) {
  const {t}=useLanguage();
  const tick=slider.value;
  const signature=normalizeTimeSignature(project.timeSignature);
  const beat=Math.floor(Math.min(tick,Math.max(0,project.lengthTicks-1))/ticksPerBeat(signature));
  const bar=1+Math.floor(beat/signature.numerator);
  const inBar=beat%signature.numerator;
  const secondsPerTick=60/(PPQ*project.bpm);
  const elapsed=totalTime(tick*secondsPerTick);
  const duration=totalTime(project.lengthTicks*secondsPerTick);
  return <View nativeID="midi8-transport" style={styles.transportPanel}>
    <View style={styles.transportRow}>
      <View accessible accessibilityLabel={t('{elapsed} из {duration}',{elapsed,duration})} style={styles.clock}>
        <Text style={styles.clockValue}>{elapsed}</Text>
        <Text style={styles.clockTotal}>/ {duration}</Text>
      </View>
      <View accessible accessibilityLabel={t('Такт {bar}, доля {beat}',{bar:bar,beat:inBar+1})} style={styles.position}>
        <Text style={styles.positionText}>{t('Такт {bar} / {total}',{bar:bar,total:project.bars})}</Text>
        <View style={styles.beats}>{Array.from({length:Math.min(signature.numerator,8)},(_,i)=><View key={i}
          style={[styles.beat,status!=='stopped' && i===Math.floor(inBar*Math.min(signature.numerator,8)/signature.numerator) && {backgroundColor:C.accentPanel}]}/>)}</View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Изменить темп, {bpm} BPM',{bpm:project.bpm})}
        onPress={onTempo} style={({pressed})=>[styles.tempo,pressed && s.pressed]}>
        <Text style={styles.tempoValue}>{project.bpm} <Text style={styles.tempoUnit}>BPM</Text></Text>
        <Icon name="pencil-outline" size={13} color={C.mist}/>
      </Pressable>
    </View>
    <View style={styles.seekRow}>
      <PlaybackControls iconsOnly status={status} onToggle={onToggle} onStop={onStop}/>
      <View style={styles.seekFill}><PlaybackSlider {...slider}/></View>
    </View>
  </View>;
}

function Workspace({host}) {
  const {t}=useLanguage();
  const [project,setProject]=useState(()=>host ? host.project ?? freshProject() : readProject());
  const [instruments,setInstruments]=useState(()=>tracks.map(track=>track.id));
  const [sectionTypes,setSectionTypes]=useState([]);
  const [timing,setTiming]=useState({choice:4,minutes:'1',seconds:'00',bars:null});
  const [tab,setTab]=useState('studio'), [part,setPart]=useState(null);
  const [editorStartBar,setEditorStartBar]=useState(0);
  const [playbackStatus,setPlaybackStatus]=useState('stopped'), [progress,setProgress]=useState(null);
  const [seekPreview,setSeekPreview]=useState(null), [scrubbing,setScrubbing]=useState(false);
  const [seekRevision,setSeekRevision]=useState(0);
  const seekStatus=useRef(null);
  const [gridTouched,setGridTouched]=useState(false);
  const [solo,setSolo]=useState(false), [busy,setBusy]=useState(false);
  const soloPart=useRef(null);
  const [mutedParts,setMutedParts]=useState([]);
  const mutedRef=useRef(mutedParts);
  const [notice,setNotice]=useState('');
  const [tempoDraft,setTempoDraft]=useState(null);
  const [projectMeterDraft,setProjectMeterDraft]=useState(null);
  const chosenMeter=parseMeter(projectMeterDraft);
  const meterFits=!!chosenMeter && project.lengthTicks<=maxProjectTicks(chosenMeter);
  const history=useRef([]), transport=useRef(0), pending=useRef(null), scroller=useRef(null);
  const [keys,setKeys]=useState({draft:'',stored:null,busy:true,revision:0});
  const latestKeys=useRef(keys);
  const keySession=useRef(null);
  const apiKey=keys.draft;
  const hasStoredKey=keys.stored!==null;
  const keySaved=hasStoredKey && apiKey.trim()===keys.stored;
  function updateKeys(patch) {
    latestKeys.current={...latestKeys.current,...patch};
    setKeys(latestKeys.current);
  }
  const editKey=value=>updateKeys({draft:value,revision:latestKeys.current.revision+1});
  useEffect(()=>{
    const session={};
    keySession.current=session;
    SecureStore.getItemAsync(credentialName).then(key=>{
      if (keySession.current!==session) return;
      const stored=key?.trim() || null;
      const draft=latestKeys.current.revision===0 ? stored??'' : latestKeys.current.draft;
      updateKeys({stored,draft,busy:false});
    }).catch(()=>{
      if (keySession.current!==session) return;
      updateKeys({busy:false});
      Alert.alert(t('Ключ'),t('Не удалось прочитать защищённое хранилище устройства.'));
    });
    return ()=>{keySession.current=null;};
  },[]);
  async function changeStoredKey(remove) {
    const session=keySession.current;
    const before=latestKeys.current;
    const key=before.draft.trim();
    if (!session || before.busy || (remove ? !before.stored : !key)) return false;
    updateKeys({busy:true});
    try {
      if (remove) await SecureStore.deleteItemAsync(credentialName);
      else await SecureStore.setItemAsync(credentialName,key,{keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY});
      if (keySession.current!==session) return false;
      const current=latestKeys.current;
      const unchanged=current.revision===before.revision;
      const clearDraft=remove && unchanged && key===before.stored;
      updateKeys({stored:remove?null:key,draft:clearDraft?'':current.draft,busy:false});
      return unchanged;
    } catch {
      if (keySession.current===session) {
        updateKeys({busy:false});
        Alert.alert(t('Ключ'),t(remove?'Не удалось удалить сохранённый ключ.':'Не удалось сохранить ключ в защищённом хранилище устройства.'));
      }
      return false;
    }
  }
  const saveKey=()=>changeStoredKey(false);
  const forgetKey=()=>changeStoredKey(true);
  const bars=project.bars;
  const meta=tracks.find(t=>t.id===part);
  const stop=()=>{
    transport.current++;
    seekStatus.current=null;setSeekPreview(null);setScrubbing(false);
    stopPlayback();setPlaybackStatus('stopped');setProgress(null);
  };
  const mountRevision=useRef(0);
  useEffect(()=>{
    if (!host?.subscribeTransport) return;
    return host.subscribeTransport(snapshot=>{
      if (snapshot.error) {
        setNotice(snapshot.error.message);
        if (snapshot.stopped) setPlaybackStatus('stopped');
        return;
      }
      const ended=snapshot.status==='ended';
      setPlaybackStatus(ended?'stopped':snapshot.status);
      setProgress(ended || (snapshot.status==='stopped' && snapshot.tick===0) ? null : snapshot.tick);
      soloPart.current=snapshot.soloPart;
      setSolo(snapshot.soloPart!==null);
      if (snapshot.mutedParts.length!==mutedRef.current.length ||
          snapshot.mutedParts.some(id=>!mutedRef.current.includes(id))) {
        mutedRef.current=snapshot.mutedParts;
        setMutedParts(snapshot.mutedParts);
      }
    });
  },[host]);
  useEffect(()=>{
    const revision=++mountRevision.current;
    // Fast Refresh immediately reattaches effects on the same mounted workspace.
    return ()=>queueMicrotask(()=>{
      if (mountRevision.current!==revision) return;
      transport.current++;
      if (!host) stopPlayback();
      pending.current?.abort();
    });
  },[]);
  useEffect(()=>{
    if (!host) return;
    let initial=true;
    return host.subscribeProject(restored=>{
      if (!initial) {
        pending.current?.abort();
        history.current=[];
        seekStatus.current=null;
        setSeekPreview(null);
        setScrubbing(false);
        setPart(null);
      }
      if (restored) setProject(restored);
      else if (!initial) setProject(freshProject());
      initial=false;
    });
  },[host]);
  useEffect(()=>{
    if (host) {
      host.saveProject(project).catch(()=>setNotice('Не удалось сохранить проект на устройстве. Экспортируйте MIDI.'));
      return;
    }
    try {
      const file=projectFile();
      if (!file.exists) file.create();
      file.writeSync(JSON.stringify({...project,version:2}));
    } catch { setNotice('Не удалось сохранить проект на устройстве. Экспортируйте MIDI.'); }
  },[project,host]);
  function commit(next) {
    if (!host) stop();
    history.current=[...history.current.slice(-11),project];
    setProject(next);
  }
  function undo() {
    if (!history.current.length) return;
    if (!host) stop();
    setProject(history.current.pop());setNotice('');
  }
  function chooseSolo(id) {
    soloPart.current=id;
    setSolo(id!==null);
    setPlaybackPart(id);
  }
  const toggleTrackSound=useCallback(id=>{
    const current=mutedRef.current;
    const next=current.includes(id)?current.filter(part=>part!==id):[...current,id];
    mutedRef.current=next;
    setPlaybackMuted(next);
    setMutedParts(mutedRef.current);
  },[]);
  function navigate(next) {
    if (tab==='generate' && next!=='generate') pending.current?.abort();
    if (soloPart.current!==null) chooseSolo(null);
    seekStatus.current=null;setSeekPreview(null);setScrubbing(false);
    setPart(null);setGridTouched(false);setTab(next);setNotice('');
    scroller.current?.scrollTo({y:0,animated:false});
  }
  const openTrack=useCallback((id,firstBar)=>{
    setEditorStartBar(firstBar);
    setPart(id);
    scroller.current?.scrollTo({y:0,animated:false});
  },[]);
  useEffect(()=>{
    const subscription=BackHandler.addEventListener('hardwareBackPress',()=>{
      if (part || tab!=='studio') {navigate('studio');return true;}
      return false;
    });
    return ()=>subscription.remove();
  },[tab,part,solo]);
  async function startPlayback(startTick) {
    if (!project.notes.length && !soloPart.current) {setNotice('На дорожке пока нет нот.');return;}
    const token=++transport.current;
    try {
      setPlaybackStatus('playing');setProgress(startTick);
      await playArrangement(project.notes,project.bpm,{
        lengthTicks:project.lengthTicks,startTick,soloPart:soloPart.current,mutedParts:mutedRef.current,
        onProgress:tick=>{if(token===transport.current)setProgress(tick);},
        onPause:()=>{if(token===transport.current)setPlaybackStatus('paused');},
        onMixError:(error,activePart,activeMuted)=>{
          if(token!==transport.current)return;
          soloPart.current=activePart;
          setSolo(activePart!==null);
          if (activeMuted) {mutedRef.current=activeMuted;setMutedParts(activeMuted);}
          Alert.alert(t('Воспроизведение'),translateStudioMessage(t,error.message));
        },
        onEnd:error=>{if(token===transport.current){setPlaybackStatus('stopped');setProgress(null);if(error)Alert.alert(t('Воспроизведение'),translateStudioMessage(t,error.message));}}
      });
    } catch(error) {
      if(token===transport.current){stop();Alert.alert(t('Воспроизведение'),translateStudioMessage(t,error.message));}
    }
  }
  function togglePlayback() {
    if (playbackStatus==='playing') {
      if (pausePlayback()) setPlaybackStatus('paused');
      else stop();
      return;
    }
    if (playbackStatus==='paused' && resumePlayback()) {
      setPlaybackStatus('playing');
      return;
    }
    startPlayback(progress!=null && progress<project.lengthTicks?progress:0);
  }
  function seekTo(value) {
    const tick=Math.min(project.lengthTicks,Math.max(0,Math.round(value)));
    const shouldPlay=(seekStatus.current??playbackStatus)==='playing';
    setSeekRevision(previous=>previous+1);
    setSeekPreview(null);
    if (host?.seekPlayback) {
      host.seekPlayback(tick,shouldPlay && tick<project.lengthTicks);
      setProgress(tick);
      return;
    }
    if (shouldPlay && tick<project.lengthTicks) {
      startPlayback(tick);
    } else {
      transport.current++;
      stopPlayback();
      setProgress(tick);
      if (tick===project.lengthTicks) setPlaybackStatus('stopped');
    }
  }
  const slider={
    timeSignature:project.timeSignature,value:Math.max(0,Math.min(seekPreview??progress??0,project.lengthTicks)),max:project.lengthTicks,bpm:project.bpm,
    onPreview:setSeekPreview,onCommit:seekTo,onCancel:()=>setSeekPreview(null),
    onScrubbingChange:active=>{
      seekStatus.current=active?playbackStatus:null;
      setScrubbing(active);
    }
  };
  async function generate(options) {
    if (busy) return;
    setBusy(true);
    const controller=new AbortController();pending.current=controller;
    try {
      const {append,layer}=options;
      const bpm=append || layer?project.bpm:options.bpm;
      const offset=append?project.lengthTicks:0;
      let sectionTypes=options.sectionTypes;
      const params={...options,bpm,offset:sectionTypes?.length?0:offset};
      let out;
      let sourcePhrase;
      let settings=options;
      if(options.kind==='prompt') {
        const phrase=await requestArrangement({...params,projectTempo:append || layer,apiKey:apiKey.trim(),signal:controller.signal});
        const motifBars=phrase.lengthTicks/ticksPerBar(phrase.timeSignature);
        const lengthTicks=arrangementLength(phrase.targetBars,phrase.bpm,null,phrase.durationSeconds,phrase.timeSignature);
        settings=phrase;
        sectionTypes=phrase.sectionTypes;
        if (sectionTypes.length) {
          sourcePhrase=phrase;
          out={...phrase,lengthTicks};
        } else {
          out=lengthTicks===phrase.lengthTicks?phrase:repeatPhrase(phrase,motifBars,null,phrase.durationSeconds,phrase.targetBars);
        }
      } else {
        out=generateArrangement(params);
      }
      if(controller.signal.aborted) return;
      if (sectionTypes?.length) out=arrangeGeneratedSections(out,sectionTypes,sourcePhrase,options.inferFromPrompt);
      if (append && (sectionTypes?.length || options.kind==='prompt')) {
        out={...out,notes:out.notes.map(note=>({...note,start:note.start+offset}))};
      }
      const notes=layer?layerNotes(project.notes,out.notes):append?[...project.notes,...out.notes]:out.notes;
      if(notes.length>MAX_NOTES) throw Error('Проект превысил предел в '+MAX_NOTES+' нот.');
      const lengthTicks=layer?Math.max(project.lengthTicks,out.lengthTicks):offset+out.lengthTicks;
      const timeSignature=out.timeSignature;
      if (lengthTicks>maxProjectTicks(timeSignature)) throw Error('В конце проекта недостаточно места для выбранной длины.');
      let sections=project.sections;
      if (!append && !layer) sections=out.sections;
      else if (out.sections?.length) {
        sections=layer?mergeLayerSections(project.sections,out.sections,lengthTicks):
          [...(project.sections??[]),...out.sections.map(section=>({...section,start:section.start+offset}))];
      }
      if (layer && notes.length===project.notes.length && lengthTicks===project.lengthTicks &&
          (sections?.length??0)===(project.sections?.length??0)) throw Error('Все ноты новой партии уже звучат в проекте.');
      commit({...(append || layer?project:{genre:settings.genre,mode:settings.mode,key:settings.key}),
        timeSignature,bpm:out.bpm,notes,lengthTicks,bars:barCount(lengthTicks,timeSignature),sections});
      navigate('studio');
    } catch(error) {
      if (!controller.signal.aborted && !showOpenAiLimitAlert(error,t)) Alert.alert(t('Генератор'),translateStudioMessage(t,error.message));
    } finally {
      if(pending.current===controller) pending.current=null;
      setBusy(false);
    }
  }
  return <SafeAreaView nativeID="midi8-workspace" style={s.safe} edges={['top','left','right']}>
    <StatusBar barStyle="light-content"/>
    <View nativeID="midi8-brand" style={styles.brandRow}><View style={styles.brandLockup}>
      <StringsMark/>
      <Image source={require('../assets/midi8-wordmark.png')} style={styles.wordmark} resizeMode="contain"
        fadeDuration={0} accessible accessibilityRole="image" accessibilityLabel="midi8"/></View>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Отменить изменение')} onPress={undo} disabled={!history.current.length}
        style={[styles.undo,!history.current.length && s.disabled]}><Icon name="arrow-undo" size={18}/></Pressable>
    </View>
    <KeyboardAvoidingView nativeID="midi8-body" style={{flex:1}} behavior={Platform.OS==='ios'?'padding':undefined}>
    <ScrollView nativeID={'midi8-page-'+(tab==='studio' && part?'roll':tab)} ref={scroller} scrollEnabled={!gridTouched && !scrubbing} nestedScrollEnabled
      keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      {tab==='studio' && !part && <>
        <View nativeID="midi8-project-info" style={styles.projectInfo}>
          <HeadingText style={styles.projectLabel}>{t('Аккомпанемент')}</HeadingText>
          <HeadingText accessibilityRole="header" style={styles.projectTitle}>{project.title || t(genreName(project.genre))}</HeadingText>
          <View style={s.row}>
            <Text style={styles.projectMeta}>{project.genre==='imported'?t('MIDI-проект'):keyName(project,t)}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('Размер такта')}
              onPress={()=>setProjectMeterDraft((project.timeSignature?.numerator??4)+'/'+(project.timeSignature?.denominator??4))}
              style={({pressed})=>[styles.meterButton,pressed && s.pressed]}>
              <Text style={styles.meterValue}>{project.timeSignature?.numerator??4}/{project.timeSignature?.denominator??4}</Text>
              <Icon name="pencil-outline" size={12} color={C.faint}/>
            </Pressable>
          </View>
        </View>
        <StudioTransport project={project} slider={slider} status={playbackStatus} onToggle={togglePlayback} onStop={stop}
          onTempo={()=>setTempoDraft(String(project.bpm))}/>
        <SongStructure project={project} playhead={slider.value} onChange={commit} onSeek={seekTo}/>
        <View style={{gap:9}}>
          <HeadingText accessibilityRole="header" style={s.h2}>{t('Дорожки')}</HeadingText>
          <ArrangementTracks timeSignature={project.timeSignature} notes={project.notes} lengthTicks={project.lengthTicks} progress={seekPreview??progress}
            playing={playbackStatus==='playing'} seekRevision={seekRevision} onOpenTrack={openTrack} mutedParts={mutedParts} onTogglePart={toggleTrackSound}/>
        </View>
      </>}
      {tab==='studio' && part && <>
        <Pressable accessibilityRole="button" style={s.row} onPress={()=>navigate('studio')}><Icon name="chevron-back" size={19} color={C.violet}/><Text style={{color:C.violet}}>{t('Все дорожки')}</Text></Pressable>
        <Heading title={meta.label}/>
        <View style={s.wrap}><PlaybackControls compact status={playbackStatus} onToggle={togglePlayback} onStop={stop}/>
          <Choice label="Соло" selected={solo} onPress={()=>chooseSolo(soloPart.current===part?null:part)}/></View>
        <View style={styles.editorSeek}>
          <Text style={styles.editorClock}>{totalTime(slider.value*60/(PPQ*project.bpm))}</Text>
          <View style={{flex:1}}><PlaybackSlider {...slider}/></View>
        </View>
        <TrackEditor key={part} timeSignature={project.timeSignature} notes={project.notes} part={part} bpm={project.bpm} transport={slider} bars={bars} lengthTicks={project.lengthTicks} initialBar={editorStartBar}
          playhead={seekPreview??progress} playing={playbackStatus==='playing'} scrubbing={scrubbing} onGridTouchChange={setGridTouched}
          onChange={notes=>{if(notes.length>MAX_NOTES){setNotice('Достигнут предел в '+MAX_NOTES+' нот.');return;}
            const lengthTicks=Math.max(project.lengthTicks,noteEnd(notes));
            commit({...project,notes,lengthTicks,bars:barCount(lengthTicks,project.timeSignature)});}}/>
      </>}
      {tab==='generate' && <Generator initial={project} timing={timing} setTiming={setTiming} instruments={instruments} setInstruments={setInstruments}
        sectionTypes={sectionTypes} setSectionTypes={setSectionTypes} apiKey={apiKey} setApiKey={editKey}
        hasStoredKey={hasStoredKey} keySaved={keySaved} keyStorageBusy={keys.busy}
        saveKey={saveKey} forgetKey={forgetKey} onGenerate={generate} busy={busy} onCancel={()=>pending.current?.abort()}
        beforeRecording={()=>{if (pausePlayback()) setPlaybackStatus('paused');}}/>}
      {tab==='settings' && <Settings/>}
      {tab==='files' && <MidiFiles project={project} defaultName={genreName(project.genre)}
        onNameProject={title=>setProject(current=>current===project?{...current,title}:current)}
        onOpenProject={(next,message)=>{commit(next);navigate('studio');if (message) setNotice(message);}}/>}
      {notice? <Text accessibilityLiveRegion="polite" style={s.body}>{translateStudioMessage(t,notice)}</Text>:null}
    </ScrollView></KeyboardAvoidingView>
    <Modal transparent visible={projectMeterDraft!==null} animationType="fade" onRequestClose={()=>setProjectMeterDraft(null)}>
      <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined} style={styles.scrim}>
        <View style={[s.panel,{width:'100%',maxWidth:360}]}>
          <MeterPicker value={projectMeterDraft??''} valid={!!chosenMeter} onChange={setProjectMeterDraft}/>
          {chosenMeter && !meterFits && <Text style={s.small}>{t('При таком размере в проекте будет больше {max} тактов.',{max:MAX_BARS})}</Text>}
          <View style={s.row}>
            <Action label="Отмена" onPress={()=>setProjectMeterDraft(null)}/>
            <Action primary label="Применить" disabled={!meterFits} onPress={()=>{
              commit({...project,timeSignature:chosenMeter,bars:barCount(project.lengthTicks,chosenMeter)});
              setTiming(old=>({...old,meter:projectMeterDraft}));
              setProjectMeterDraft(null);
            }}/>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
    <Modal transparent visible={tempoDraft!==null} animationType="fade" onRequestClose={()=>setTempoDraft(null)}>
      <KeyboardAvoidingView behavior={Platform.OS==='ios'?'padding':undefined} style={styles.scrim}>
        <View style={[s.panel,{width:'100%',maxWidth:360}]}>
          <HeadingText style={s.h2}>{t('Темп проекта')}</HeadingText>
          <TextInput accessibilityLabel={t('Темп проекта в BPM')} keyboardType="number-pad" autoFocus selectTextOnFocus
            value={tempoDraft??''} maxLength={3} onChangeText={setTempoDraft} style={s.input}/>
          <View style={s.row}>
            <Action label="Отмена" onPress={()=>setTempoDraft(null)}/>
            <Action primary label="Применить" disabled={!Number.isInteger(Number(tempoDraft)) || Number(tempoDraft)<4 || Number(tempoDraft)>999}
              onPress={()=>{commit({...project,bpm:Number(tempoDraft)});setTempoDraft(null);}}/>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
    <SafeAreaView nativeID="midi8-nav" edges={['bottom']} style={styles.nav} accessibilityRole="tablist">{tabs.map(item=><Pressable key={item.id} accessibilityRole="tab" accessibilityLabel={t(item.label)} accessibilityState={{selected:tab===item.id}}
      onPress={()=>navigate(item.id)} style={styles.navButton}>
      <View style={[styles.navIcon,tab===item.id && styles.navIconActive]}><Icon name={item.icon} size={20} color={tab===item.id?C.bg:C.faint}/></View>
      <Text style={[styles.navLabel,tab===item.id && styles.navLabelActive]}>{t(item.label)}</Text></Pressable>)}</SafeAreaView>
  </SafeAreaView>;
}
export default function Studio({host}={}){return <SafeAreaProvider><LanguageProvider><Workspace host={host}/></LanguageProvider></SafeAreaProvider>;}
const styles=StyleSheet.create({
  stopButton:{width:44,height:44,alignItems:'center',justifyContent:'center',backgroundColor:C.raised,borderRadius:12},
  keyFields:{gap:8},
  keyHeader:{minHeight:48,flexDirection:'row',alignItems:'center',gap:11},
  keySummary:{flex:1,gap:3},
  pasteGroup:{minHeight:48,flexDirection:'row',alignItems:'center',backgroundColor:C.action,borderRadius:10},
  systemPaste:{width:48,height:48},
  pasteWord:{minHeight:48,justifyContent:'center',paddingRight:12,paddingLeft:2},
  pasteButton:{minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:7,
    paddingHorizontal:12,borderRadius:10,backgroundColor:C.action},
  pasteLabel:{color:C.actionInk,fontSize:14,fontWeight:'700'},
  manualKey:{minHeight:48,justifyContent:'center',paddingHorizontal:6},
  manualKeyLabel:{fontSize:14,fontWeight:'600',color:C.actionText},
  brandRow:{paddingHorizontal:19,paddingTop:6,paddingBottom:7,flexDirection:'row',alignItems:'center',justifyContent:'space-between',
    borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:C.border},
  scrim:{flex:1,justifyContent:'center',alignItems:'center',backgroundColor:'#160c22bd',padding:24},
  brandLockup:{flexDirection:'row',alignItems:'center',gap:11},
  wordmark:{width:108,height:36},
  undo:{width:44,height:44,alignItems:'center',justifyContent:'center'},
  projectInfo:{gap:3,paddingTop:2},
  projectLabel:{color:C.actionText,fontSize:13,fontWeight:'600',letterSpacing:.6},
  projectTitle:{color:C.white,fontSize:42,fontWeight:'800',letterSpacing:-1.5},
  projectMeta:{color:C.muted,fontSize:15,fontWeight:'500'},
  meterButton:{minHeight:36,flexDirection:'row',alignItems:'center',gap:5,paddingHorizontal:8,borderRadius:8,backgroundColor:C.panel},
  meterValue:{color:C.mist,fontSize:15,fontWeight:'600',fontVariant:['tabular-nums']},
  transportPanel:{backgroundColor:C.mist,paddingHorizontal:10,paddingVertical:6,borderRadius:12,gap:2},
  transportRow:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:6},
  transportButtons:{flexDirection:'row',alignItems:'center',gap:4},
  playIcon:{width:44,height:44,alignItems:'center',justifyContent:'center',borderRadius:10,backgroundColor:C.action},
  seekRow:{flexDirection:'row',alignItems:'center',gap:8},
  seekFill:{flex:1},
  clock:{flexDirection:'row',alignItems:'baseline',gap:4},
  clockValue:{color:C.bg,fontSize:29,fontWeight:'600',letterSpacing:-1,fontVariant:['tabular-nums']},
  clockTotal:{color:C.raised,fontSize:13,fontWeight:'500',fontVariant:['tabular-nums']},
  tempo:{minHeight:44,paddingHorizontal:8,borderRadius:8,backgroundColor:C.bg,flexDirection:'row',alignItems:'center',gap:5},
  tempoValue:{color:C.mist,fontSize:17,fontWeight:'700',fontVariant:['tabular-nums']},
  tempoUnit:{fontWeight:'600',fontSize:11,letterSpacing:.45},
  editorSeek:{flexDirection:'row',alignItems:'center',gap:10,paddingHorizontal:12,borderRadius:10,backgroundColor:C.mist},
  editorClock:{color:C.bg,fontSize:14,fontWeight:'700',fontVariant:['tabular-nums']},
  position:{alignItems:'flex-end',gap:5},
  positionText:{fontSize:12,color:C.bg,fontVariant:['tabular-nums']},
  beats:{flexDirection:'row',gap:3},beat:{width:12,height:3,borderRadius:1,backgroundColor:C.bg+'48'},
  nav:{flexDirection:'row',backgroundColor:C.bg,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border,
    paddingHorizontal:12,paddingVertical:1},
  navButton:{flex:1,alignItems:'center',justifyContent:'center',gap:1,minHeight:Platform.OS==='ios'?44:48},
  navIcon:{minWidth:42,alignItems:'center',paddingVertical:1,borderRadius:9},
  navIconActive:{backgroundColor:C.mist},
  navLabel:{color:C.faint,fontSize:11,fontWeight:'500',includeFontPadding:false},
  navLabelActive:{color:C.mist,fontWeight:'700'}
});
