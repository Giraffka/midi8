import React, {createContext, useCallback, useContext, useMemo, useState} from 'react';
import * as SecureStore from 'expo-secure-store';
import studio from './studioTranslations';
import secondary from './secondaryTranslations';
import destination from './destinationTranslations';
import sectionTranslations from './sectionTranslations';

const preferenceKey='midi8.interface-language.v1';
export const languages=[
  {id:'ru',name:'Русский'},
  {id:'en',name:'English'}
];
const english={
  ...studio,...secondary,...destination,...sectionTranslations,
  'Структура':'Song structure',
  'Курсор на шкале долей':'Beat ruler playhead',
  'Случайный аккомпанемент':'Random accompaniment',
  'Подобрать жанр, тональность и темп':'Choose a random genre, key and tempo',
  'Рандом':'Random',
  'Наложить с начала':'Layer from the start',
  'Добавить в конец':'Append to the end',
  'Новые партии звучат в темпе проекта · {bpm} BPM':'Layered and appended parts use the project tempo · {bpm} BPM',
  'В конце проекта недостаточно места для выбранной длины.':'The remaining project length is too short for this addition.',
  'Все ноты новой партии уже звучат в проекте.':'The project already plays every note in this part.',
  'Добавить часть':'Add section',
  'Часть':'Section',
  'Длина в тактах':'Length in bars',
  'Куда вставить':'Insert at',
  'В начало':'Beginning',
  'В конец':'End',
  'Вставить часть':'Insert section',
  'Перейти к части {name}, {time}':'Go to {name}, {time}',
  'Настройки':'Settings',
  'Язык интерфейса':'Interface language',
  'Папка для MIDI':'MIDI export folder',
  'Загрузка…':'Loading…',
  'Спрашивать при сохранении':'Ask each time',
  'Выбрать папку':'Choose folder',
  'Изменить папку':'Change folder',
  'После перезапуска iOS попросит снова подтвердить доступ к папке.':'After a restart, iOS will ask you to confirm access to the folder again.',
  'Не удалось прочитать настройку папки.':'Could not read the folder preference.',
  'Не удалось изменить папку.':'Could not change the folder.',
  'Не удалось сохранить язык.':'Could not save the language.',
  'Разработчик':'Developer',
  'Конфиденциальность':'Privacy',
  'Разработчик midi8 не собирает данные о вас. Ваши проекты и настройки хранятся на устройстве, а сохранённый API-ключ — в его защищённом хранилище.':'The midi8 developer does not collect data about you. Your projects and settings stay on your device. If you save an API key, it is kept in your device’s secure storage.',
  'Генерация по жанру работает локально. При генерации по промпту приложение отправляет текст и музыкальные параметры напрямую в OpenAI с вашим ключом. При расшифровке диктовки в OpenAI отправляется аудиозапись.':'Genre generation runs on your device. When you generate from a prompt, the app sends your text and music settings directly to OpenAI using your key. When you request a transcription, it sends the recording to OpenAI.',
  'Предложения по новым функциям и сообщения об ошибках.':'For feature requests and bug reports.',
  'Не удалось открыть ссылку.':'Could not open the link.'
};

const hasKey=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);

export function translate(language,text,values) {
  if (typeof text!=='string') return text;
  const result=language==='en' && hasKey(english,text) ? english[text] : text;
  return values ? result.replace(/\{(\w+)\}/g,(token,name)=>
    hasKey(values,name)?String(values[name]):token) : result;
}

const LanguageContext=createContext(null);

export function LanguageProvider({children}) {
  const [language,setLanguage]=useState(()=>{
    try { return SecureStore.getItem(preferenceKey)==='en'?'en':'ru'; }
    catch { return 'ru'; }
  });
  const changeLanguage=useCallback(next=>{
    if (!languages.some(item=>item.id===next)) return;
    const saved=SecureStore.setItem(preferenceKey,next);
    if (saved?.then) return saved.then(()=>setLanguage(next));
    setLanguage(next);
  },[]);
  const t=useCallback((text,values)=>translate(language,text,values),[language]);
  const value=useMemo(()=>({language,changeLanguage,t}),[language,changeLanguage,t]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export const useLanguage=()=>useContext(LanguageContext);
