import {HeadingText} from './headingFonts';
import React, {useEffect, useRef, useState} from 'react';
import {Linking, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {Action, C, Heading, Icon, s} from './ui';
import {languages, useLanguage} from './language';
import {chooseMidiDestination, clearMidiDestination, getMidiDestination} from './midiDestination';

const contacts=[
  {name:'Telegram',handle:'@giraffka',icon:'paper-plane-outline',url:'https://t.me/giraffka'},
  {name:'GitHub',handle:'Giraffka',icon:'logo-github',url:'https://github.com/Giraffka/'}
];

export default function Settings() {
  const {language,t,changeLanguage}=useLanguage();
  const [folder,setFolder]=useState(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const mounted=useRef(false), running=useRef(false);

  useEffect(()=>{
    let active=true;
    mounted.current=true;
    getMidiDestination().then(saved=>{if(active)setFolder(saved);})
      .catch(()=>{if(active)setError('Не удалось прочитать настройку папки.');})
      .finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;mounted.current=false;};
  },[]);

  async function updateFolder(reset) {
    if (busy || running.current) return;
    running.current=true;
    setBusy(true);setError('');
    try {
      if (reset) {
        await clearMidiDestination();
        if (mounted.current) setFolder(null);
      } else {
        const selection=await chooseMidiDestination();
        if (selection && mounted.current) setFolder(selection);
      }
    } catch {if (mounted.current) setError('Не удалось изменить папку.');}
    finally {running.current=false;if(mounted.current)setBusy(false);}
  }

  async function selectLanguage(next) {
    setError('');
    try {await changeLanguage(next);}
    catch {setError('Не удалось сохранить язык.');}
  }

  async function openContact(url) {
    setError('');
    try {await Linking.openURL(url);}
    catch {if (mounted.current) setError('Не удалось открыть ссылку.');}
  }

  return <>
    <Heading title="Настройки"/>
    <View nativeID="midi8-language" style={s.panel}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Язык интерфейса')}</HeadingText>
      <View style={styles.languages} accessibilityRole="radiogroup">
        {languages.map(item=>{
          const selected=language===item.id;
          return <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{checked:selected}}
            accessibilityLabel={item.name} onPress={()=>selectLanguage(item.id)}
            style={({pressed})=>[styles.option,selected && styles.selected,pressed && s.pressed]}>
            <Text style={[styles.language,selected && styles.selectedText]}>{item.name}</Text>
            {selected && <Icon name="checkmark" size={18} color={C.actionInk}/>}
          </Pressable>;
        })}
      </View>
    </View>
    <View nativeID="midi8-folder" style={s.panel}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Папка для MIDI')}</HeadingText>
      <View style={s.row}><Icon name="folder-outline" size={21} color={C.mist}/>
        <Text style={[s.body,styles.flex]}>{folder?.name || t(busy?'Загрузка…':'Спрашивать при сохранении')}</Text>
      </View>
      {folder && Platform.OS==='ios' && <Text style={s.small}>{t('После перезапуска iOS попросит снова подтвердить доступ к папке.')}</Text>}
      <View style={s.wrap}>
        <Action compact icon="folder-open-outline" label={folder?'Изменить папку':'Выбрать папку'}
          disabled={busy} onPress={()=>updateFolder(false)}/>
        {folder && <Action compact label="Спрашивать при сохранении" disabled={busy} onPress={()=>updateFolder(true)}/>}
      </View>
    </View>
    <View nativeID="midi8-privacy" style={s.panel}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Конфиденциальность')}</HeadingText>
      <Text style={s.body}>{t('Разработчик midi8 не собирает данные о вас. Ваши проекты и настройки хранятся на устройстве, а сохранённый API-ключ — в его защищённом хранилище.')}</Text>
      <Text style={s.body}>{t('Генерация по жанру работает локально. При генерации по промпту приложение отправляет текст и музыкальные параметры напрямую в OpenAI с вашим ключом. При расшифровке диктовки в OpenAI отправляется аудиозапись.')}</Text>
    </View>
    <View nativeID="midi8-developer" style={s.panel}>
      <HeadingText accessibilityRole="header" style={s.h2}>{t('Разработчик')}</HeadingText>
      <Text style={s.body}>{t('Предложения по новым функциям и сообщения об ошибках.')}</Text>
      <View>{contacts.map((contact,index)=><Pressable key={contact.name} accessibilityRole="link"
        accessibilityLabel={contact.name+', '+contact.handle} onPress={()=>openContact(contact.url)}
        style={({pressed})=>[styles.contact,index>0 && styles.divider,pressed && s.pressed]}>
        <Icon name={contact.icon} size={21} color={C.mist}/>
        <Text style={[s.fieldLabel,styles.flex]}>{contact.name}</Text><Text style={styles.handle}>{contact.handle}</Text>
        <Icon name="open-outline" size={16} color={C.faint}/>
      </Pressable>)}</View>
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.body}>{t(error)}</Text>}
  </>;
}

const styles=StyleSheet.create({
  languages:{flexDirection:'row',flexWrap:'wrap',gap:8},
  option:{flexGrow:1,flexBasis:100,minHeight:44,paddingHorizontal:13,borderRadius:9,backgroundColor:C.raised,
    flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:6},
  selected:{backgroundColor:C.mist},language:{color:C.white,fontWeight:'600',fontSize:15},
  selectedText:{color:C.actionInk},flex:{flex:1},
  contact:{minHeight:47,flexDirection:'row',alignItems:'center',gap:10},
  divider:{borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:C.border},
  handle:{color:C.actionText,fontSize:14,fontWeight:'600'}
});
