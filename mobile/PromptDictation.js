import {useLanguage} from './language';
import {translateStudioMessage} from './studioTranslations';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Linking, Platform, Text, View} from 'react-native';
import {AudioModule, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync} from 'expo-audio';
import {Directory, File, Paths} from 'expo-file-system';
import {Action, C, s} from './ui';
import {showOpenAiLimitAlert} from './openAiLimitAlert';
import {transcribeRecording} from './transcription';

const prefix='struny-dictation-';
const cacheFolder=()=>new Directory(Paths.cache,Platform.OS==='ios'?'ExpoAudio':'Audio');
const activeFiles=new Set();
let serial=0;
let hardware=Promise.resolve();

// The recording mode is shared by every screen, including a newly mounted generator.
function queueMicrophone(task) {
  const next=hardware.then(task);
  hardware=next.catch(()=>{});
  return next;
}

function removeOrphans() {
  try {
    const folder=cacheFolder();
    if (!folder.exists) return;
    for (const entry of folder.list()) {
      if (entry instanceof File && /^struny-dictation-\d+-\d+\.m4a$/.test(entry.name) && !activeFiles.has(entry.name)) {
        entry.delete();
      }
    }
  } catch {
    // A protected cache can become available after the phone is unlocked.
  }
}

function removeRecording(session) {
  activeFiles.delete(session.file.name);
  try {
    if (session.file.exists) session.file.delete();
  } catch {
    // The next foreground visit also clears interrupted or previously locked files.
    removeOrphans();
  }
}

async function releaseMicrophone(session) {
  const recorder=session.recorder;
  session.recorder=null;
  try {
    if (recorder) {
      session.subscription?.remove();
      try { await recorder.stop(); }
      finally { recorder.release(); }
    }
  } finally {
    if (session.changedMode) {
      session.changedMode=false;
      await setAudioModeAsync({allowsRecording:false,playsInSilentMode:true});
    }
  }
}

function waitForForeground(signal) {
  if (signal.aborted) return Promise.resolve(false);
  if (AppState.currentState==='active' || AppState.currentState==null) return Promise.resolve(true);
  // Allow the OS permission sheet to dismiss, without arming the mic on a later visit.
  const deadline=Date.now()+1800;
  return new Promise(resolve=>{
    const finish=available=>{
      clearTimeout(timeout);
      subscription.remove();
      signal.removeEventListener('abort',cancel);
      resolve(available);
    };
    const cancel=()=>finish(false);
    const subscription=AppState.addEventListener('change',state=>{if (state==='active') finish(Date.now()<=deadline);});
    const timeout=setTimeout(cancel,1800);
    signal.addEventListener('abort',cancel);
    if (signal.aborted) cancel();
    else if (AppState.currentState==='active') finish(true);
  });
}

export default function PromptDictation({apiKey,onText,beforeRecording,disabled,onBusyChange}) {
  const {t}=useLanguage();
  const [stage,setStage]=useState('idle');
  const [message,setMessage]=useState('');
  const [showSettings,setShowSettings]=useState(false);
  const active=useRef(null);
  const mounted=useRef(false);
  const key=(apiKey??'').trim();
  const previousKey=useRef(key);

  const end=useCallback((session,notice='')=>{
    if (!session || active.current!==session) return;
    active.current=null;
    session.controller.abort();
    session.onBusyChange?.(false);
    if (mounted.current) {
      setStage('idle');
      setMessage(notice);
    }
    if (session.microphoneReleased) {
      removeRecording(session);
    } else {
      queueMicrophone(async()=>{
        try {await releaseMicrophone(session);}
        finally {removeRecording(session);}
      });
    }
  },[]);

  useEffect(()=>{
    mounted.current=true;
    removeOrphans();
    const subscription=AppState.addEventListener('change',state=>{
      if (state==='active') {removeOrphans();return;}
      const session=active.current;
      // The OS permission dialog can temporarily hide our activity.
      if (session && session.phase!=='permission') end(session,'Диктовка отменена.');
    });
    return ()=>{
      mounted.current=false;
      subscription.remove();
      end(active.current);
    };
  },[end]);

  useEffect(()=>{
    if (disabled || key!==previousKey.current) end(active.current,'Диктовка отменена.');
    previousKey.current=key;
  },[key,disabled,end]);

  async function begin() {
    if (active.current || disabled) return;
    setShowSettings(false);
    if (!key) {
      setMessage('Для распознавания через OpenAI введите API-ключ.');
      return;
    }
    const name=prefix+Date.now()+'-'+(++serial);
    const file=new File(cacheFolder(),name+'.m4a');
    const session={phase:'permission',file,onBusyChange,controller:new AbortController()};
    active.current=session;
    activeFiles.add(file.name);
    onBusyChange?.(true);
    setMessage('');
    setStage('preparing');
    try {
      const permission=await requestRecordingPermissionsAsync();
      if (active.current!==session) return;
      if (!permission.granted) {
        setShowSettings(permission.canAskAgain===false);
        end(session,'Чтобы записать голос, разрешите доступ к микрофону.');
        return;
      }
      session.phase='preparing';
      // On some devices the permission promise settles before the activity is visible.
      const foreground=await waitForForeground(session.controller.signal);
      if (active.current!==session) return;
      if (!foreground) {
        end(session,'Для записи откройте приложение и нажмите «Надиктовать».');
        return;
      }
      await queueMicrophone(async()=>{
        if (active.current!==session) return;
        await beforeRecording?.();
        if (active.current!==session) return;
        session.changedMode=true;
        await setAudioModeAsync({allowsRecording:true,playsInSilentMode:true,allowsBackgroundRecording:false});
        if (active.current!==session) return;
        const preset=RecordingPresets.HIGH_QUALITY;
        const options={...preset[Platform.OS],extension:preset.extension,sampleRate:preset.sampleRate,
          numberOfChannels:1,bitRate:64000,directory:'cache',fileName:name};
        const recorder=new AudioModule.AudioRecorder(options);
        session.recorder=recorder;
        session.subscription=recorder.addListener('recordingStatusUpdate',status=>{
          if (session.phase==='recording' && (status.hasError || status.isFinished || status.mediaServicesDidReset)) {
            end(session,'Запись прервалась. Нажмите «Надиктовать» ещё раз.');
          }
        });
        await recorder.prepareToRecordAsync();
        if (recorder.uri) session.file=new File(recorder.uri);
        if (active.current!==session) return;
        recorder.record();
        session.phase='recording';
        setStage('recording');
      });
    } catch {
      end(session,'Не удалось включить микрофон. Проверьте доступ в настройках устройства.');
    }
  }

  async function finish() {
    const session=active.current;
    if (session?.phase!=='recording') return;
    session.phase='transcribing';
    setStage('transcribing');
    try {
      await queueMicrophone(()=>releaseMicrophone(session));
      session.microphoneReleased=true;
      if (active.current!==session) return;
      if (!session.file.exists || !session.file.size) {
        end(session,'Запись пуста. Нажмите «Надиктовать» и произнесите промпт.');
        return;
      }
      const text=await transcribeRecording({uri:session.file.uri,apiKey:key,signal:session.controller.signal});
      if (active.current!==session) return;
      if (!text?.trim()) {
        end(session,'Речь не распознана. Попробуйте ещё раз.');
        return;
      }
      onText(text.trim());
      end(session,'Текст добавлен в промпт.');
    } catch (error) {
      if (!mounted.current || active.current!==session || session.controller.signal.aborted) return;
      end(session,error?.message || 'Не удалось расшифровать запись.');
      if (session.microphoneReleased) showOpenAiLimitAlert(error,t);
    }
  }

  const recording=stage==='recording';
  return <View style={{gap:6}}>
    <View style={s.wrap}>
      {stage==='idle' && <Action compact icon="mic-outline" label="Надиктовать" disabled={disabled} onPress={begin}/>}
      {recording && <Action compact primary icon="stop-circle-outline" label="Расшифровать" onPress={finish}/>}
      {stage!=='idle' && <Action compact icon="close" label="Отмена" onPress={()=>end(active.current,'Диктовка отменена.')}/>}
      {showSettings && <Action compact icon="settings-outline" label="Настройки микрофона"
        onPress={()=>Linking.openSettings().catch(()=>setMessage('Откройте настройки устройства и разрешите микрофон.'))}/>}
    </View>
    {stage!=='idle' && <Text style={[s.small,{color:recording?C.rose:C.violet}]} accessibilityLiveRegion="polite">
      {t(recording?'Идёт запись…':stage==='preparing'?'Включаю микрофон…':'Распознаю речь…')}
    </Text>}
    {!!message && <Text style={s.small} accessibilityLiveRegion="polite">{translateStudioMessage(t,message)}</Text>}
    <Text style={s.small}>{t('Кнопка «Расшифровать» отправляет запись в OpenAI по вашему API-ключу.')}</Text>
    {!key && <Text style={s.small}>{t('Без API-ключа можно надиктовать текст микрофоном клавиатуры.')}</Text>}
  </View>;
}
