import {HeadingText} from './headingFonts';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {useLanguage} from './language';
import {midiFileMessage} from './secondaryTranslations';
import {ActivityIndicator, Alert, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import {File} from 'expo-file-system';
import {exportMidiBytes} from './midiDestination';
import {encodeMidi, inspectMidi, materializeMidi} from './engine';
import {normalizeTimeSignature,ticksPerBar} from './meter';
import {listSavedProjects, loadProjectSnapshot, originalMidiFile, saveProjectSnapshot} from './projectLibrary';
import MidiImportPanel from './MidiImportPanel';
import {Action, C, Field, Heading, Icon, s} from './ui';

function midiFilename(value,fallback) {
  const base=value.replace(/\.(?:mid|midi)$/i,'').replace(/[^\p{L}\p{N} _.-]/gu,'_').trim().replace(/^\.+|\.+$/g,'');
  return (base.slice(0,80)||fallback)+'.mid';
}

export default function MidiFiles({project,defaultName,onOpenProject,onNameProject}) {
  const {language,t}=useLanguage();
  const meter=normalizeTimeSignature(project.timeSignature);
  const shareOptions={UTI:'public.midi-audio',mimeType:'audio/midi',dialogTitle:t('Поделиться MIDI')};
  const dateFormat=useMemo(()=>new Intl.DateTimeFormat(language==='en'?'en-US':'ru-RU',
    {day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}),[language]);
  const [draftName,setName]=useState(null);
  const name=draftName ?? (project.title || t(defaultName));
  const [items,setItems]=useState([]);
  const [incoming,setIncoming]=useState(null);
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const mounted=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    let active=true;
    Promise.resolve().then(listSavedProjects).then(rows=>{if (active) setItems(rows);})
      .catch(error=>{if (active) setNotice(error.message || 'Не удалось загрузить библиотеку.');});
    return ()=>{active=false;mounted.current=false;};
  },[]);

  async function run(task) {
    if (running.current) return;
    running.current=true;setBusy(true);setNotice('');
    try {await task();}
    catch (error) {
      if (mounted.current && !/user cancelle?d|отменено пользователем/i.test(error.message || ''))
        Alert.alert(t('MIDI-файлы'),midiFileMessage(t,error.message || 'Не удалось завершить операцию.'));
    } finally {
      running.current=false;
      if (mounted.current) setBusy(false);
    }
  }

  async function saveCurrent() {
    const title=name.trim();
    if (!title) return;
    Keyboard.dismiss();
    const source=project.originalLibraryId && await originalMidiFile(project.originalLibraryId);
    const entry=await saveProjectSnapshot({name:title,project,
      originalBytes:source?await source.bytes():undefined,originalName:project.originalName});
    if (mounted.current) {
      setItems(current=>[entry,...current]);
      onNameProject(title);
      setNotice({text:'Сохранено в библиотеке — {title}.',values:{title}});
    }
  }

  async function openSaved(entry) {
    const saved=await loadProjectSnapshot(entry.id);
    if (mounted.current) onOpenProject({...saved,title:entry.name,
      originalLibraryId:entry.hasOriginal?entry.id:undefined,originalName:entry.originalName});
  }

  async function pickMidi() {
    const result=await DocumentPicker.getDocumentAsync({copyToCacheDirectory:Platform.OS!=='android',type:'*/*'});
    if (result.canceled || !mounted.current) return;
    const asset=result.assets[0],file=new File(asset.uri);
    if ((asset.size??file.size)>4*1024*1024) throw Error('Выберите MIDI-файл размером до 4 МБ.');
    const bytes=await file.bytes();
    const inspection=inspectMidi(bytes);
    if (!inspection.sources.length) throw Error('В этом MIDI-файле нет нот.');
    if (mounted.current) setIncoming({name:asset.name || t('Импорт MIDI')+'.mid',bytes,inspection});
  }

  async function finishImport(mapping) {
    const out=materializeMidi(incoming.inspection,mapping);
    if (!out.notes.length) throw Error('Назначьте хотя бы одну дорожку с нотами.');
    const title=incoming.name.replace(/\.(?:mid|midi)$/i,'').trim().slice(0,80)||t('Импорт MIDI');
    const timeSignature=normalizeTimeSignature(out.timeSignature);
    const next={genre:'imported',key:0,mode:'major',bpm:out.bpm,notes:out.notes,lengthTicks:out.lengthTicks,sections:out.sections,
      timeSignature,bars:Math.max(1,Math.ceil(out.lengthTicks/ticksPerBar(timeSignature))),title};
    const entry=await saveProjectSnapshot({name:title,project:next,originalBytes:incoming.bytes,originalName:incoming.name});
    if (mounted.current) {
      setIncoming(null);
      let message='MIDI сохранён в библиотеке.';
      if (out.timeSignatureChanges && out.tempoChanges) message='MIDI сохранён в библиотеке. В редакторе используются начальные темп и размер файла.';
      else if (out.timeSignatureChanges) message='MIDI сохранён в библиотеке. В редакторе используется начальный размер файла.';
      else if (out.tempoChanges) message='MIDI сохранён в библиотеке. В редакторе используется начальный темп файла.';
      onOpenProject({...next,originalLibraryId:entry.id,originalName:entry.originalName},message);
    }
  }

  async function saveMidiFile(title,bytes,share=false) {
    const filename=midiFilename(title,t('Аккомпанемент'));
    const result=await exportMidiBytes({filename,bytes,shareOptions,share});
    if (!result || !mounted.current) return;
    setNotice(result.filename ? {text:'Файл {filename} сохранён.',values:{filename:result.filename}}
      : 'MIDI сохранён в выбранной папке.');
  }

  function exportMidi(toFolder) {
    return saveMidiFile(project.title || t(defaultName),encodeMidi(project.notes,project.bpm,project.lengthTicks,project.sections,meter),!toFolder);
  }

  async function shareOriginal(entry) {
    const original=await originalMidiFile(entry.id);
    if (!original) throw Error('Исходный файл недоступен.');
    await saveMidiFile(entry.originalName || entry.name,await original.bytes());
  }

  return <>
    <Heading title="MIDI-файлы"/>
    <View style={s.panel}>
      <Field label="Название проекта">
        <TextInput accessibilityLabel={t('Название проекта')} value={name} onChangeText={setName} maxLength={80}
          placeholder={t('Название')} placeholderTextColor={C.faint} style={s.input} returnKeyType="done"/>
      </Field>
      <Action primary icon="save-outline" label="Сохранить в библиотеку" disabled={busy || !name.trim()} onPress={()=>run(saveCurrent)}/>
      <Action icon="folder-open-outline" label="Импортировать MIDI" disabled={busy} onPress={()=>run(pickMidi)}/>
    </View>
    {busy && <ActivityIndicator color={C.actionText}/>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.body}>{typeof notice==='string'?t(notice):t(notice.text,notice.values)}</Text>}
    <View style={styles.library}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Моя библиотека')}</HeadingText>
      {items.length===0 && <Text style={s.body}>{t('Здесь появятся сохранённые проекты и импортированные MIDI.')}</Text>}
      {items.map(entry=><View key={entry.id} style={styles.entry}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Открыть проект {name}',{name:entry.name})}
          disabled={busy} onPress={()=>run(()=>openSaved(entry))}
          style={({pressed})=>[styles.open,pressed && s.pressed]}>
          <Icon name="musical-notes-outline" size={20} color={C.mist}/>
          <View style={styles.entryText}>
            <Text numberOfLines={2} style={s.label}>{entry.name}</Text>
            <Text style={s.small}>{dateFormat.format(new Date(entry.savedAt))} · {entry.bpm} BPM</Text>
          </View>
          <Icon name="chevron-forward" size={17} color={C.mist}/>
        </Pressable>
        {entry.hasOriginal && <Pressable accessibilityRole="button" disabled={busy}
          accessibilityLabel={t('Сохранить исходный MIDI, {name}',{name:entry.name})} onPress={()=>run(()=>shareOriginal(entry))}
          style={({pressed})=>[styles.original,pressed && s.pressed]}>
          <Icon name="download-outline" size={16} color={C.violet}/><Text style={styles.originalText}>{t('Сохранить исходный MIDI')}</Text>
        </Pressable>}
      </View>)}
    </View>
    <View style={s.panel}>
      <HeadingText style={s.h2}>{t('Экспорт в Cubase')}</HeadingText>
      <Text style={s.body}>{t('Темп и все партии с нотами сохранятся в одном MIDI-файле. В Cubase каждый инструмент откроется на своей дорожке.')}</Text>
      {!Number.isInteger(Math.log2(meter.denominator)) && <Text style={s.small}>{t('Размер {meter} записывается текстовой меткой MIDI. Ноты и паузы сохраняют точную длительность.',
        {meter:meter.numerator+'/'+meter.denominator})}</Text>}
      <Action icon="download-outline" label="Сохранить MIDI" disabled={busy} onPress={()=>run(()=>exportMidi(true))}/>
      <Action icon="share-social-outline" label="Поделиться файлом" disabled={busy} onPress={()=>run(()=>exportMidi(false))}/>
    </View>
    {incoming && <MidiImportPanel inspection={incoming.inspection} busy={busy}
      onConfirm={mapping=>run(()=>finishImport(mapping))} onCancel={()=>{if (!running.current) setIncoming(null);}}/>}
  </>;
}

const styles=StyleSheet.create({
  library:{gap:9},
  entry:{borderRadius:10,borderWidth:1,borderColor:C.border,backgroundColor:C.panel},
  open:{minHeight:56,flexDirection:'row',alignItems:'center',gap:10,paddingHorizontal:12,paddingVertical:8},
  entryText:{flex:1,gap:2},
  original:{minHeight:44,flexDirection:'row',alignItems:'center',gap:7,paddingHorizontal:12,
    borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  originalText:{color:C.violet,fontSize:14,fontWeight:'600'}
});
