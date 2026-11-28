import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {call} from '../bridge';
import {requestOpenAI} from './network';
import {Action,s} from '../../../mobile/ui';
import {openAiError} from '../../../mobile/engine';
import {useLanguage} from '../../../mobile/language';
import {showOpenAiLimitAlert} from '../../../mobile/openAiLimitAlert';
import {translateStudioMessage} from '../../../mobile/studioTranslations';

let sequence = 0;
export default function PromptDictation({apiKey,onText,beforeRecording,disabled,onBusyChange}) {
  const {t,language} = useLanguage();
  const [phase,setPhase] = useState('idle');
  const [message,setMessage] = useState('');
  const active = useRef(null);
  function end(session, notice) {
    if (!session || active.current !== session) return;
    active.current = null;
    clearTimeout(session.timer);
    session.controller.abort();
    call('mic.cancel',{token:session.token}).catch(() => {});
    session.notify?.(false);
    setPhase('idle');
    setMessage(notice || '');
  }
  useEffect(() => () => end(active.current), [apiKey]);
  useEffect(() => { if (disabled) end(active.current); }, [disabled]);
  async function begin() {
    if (active.current || disabled) return;
    if (!apiKey?.trim()) { setMessage('Для распознавания через OpenAI введите API-ключ.'); return; }
    const session = {token:String(++sequence),controller:new AbortController(),notify:onBusyChange};
    active.current = session;
    session.notify?.(true);
    setPhase('preparing');
    setMessage('');
    try {
      await beforeRecording?.();
      if (active.current !== session) return;
      const status = await call('mic.start',{token:session.token});
      if (active.current !== session) return;
      if (status !== 'recording') {
        end(session, language === 'en' ? 'Allow microphone access for your DAW in your system privacy settings, then try again.' :
          'Разрешите доступ к микрофону для вашей DAW в настройках конфиденциальности системы и попробуйте снова.');
        return;
      }
      setPhase('recording');
      // The native recorder stops at its limit. Sending is always an explicit action.
      session.timer = setTimeout(() => {
        if (active.current === session) setPhase('ready');
      },121000);
    } catch { end(session,'Не удалось включить микрофон. Проверьте доступ в настройках устройства.'); }
  }
  async function finish(session) {
    if (!session || session !== active.current || session.transcribing) return;
    session.transcribing = true;
    clearTimeout(session.timer);
    setPhase('transcribing');
    try {
      const response = await requestOpenAI('openai.transcribe',
        {token:session.token,apiKey:apiKey.trim()},session.controller.signal);
      if (active.current !== session) return;
      const data = JSON.parse(response.body);
      if (response.status < 200 || response.status >= 300) throw openAiError(response.status,data?.error,response.retryAfter);
      if (!data?.text?.trim()) throw new Error('Речь не распознана. Попробуйте ещё раз.');
      onText(data.text.trim());
      end(session,'Текст добавлен в промпт.');
    } catch (error) {
      if (active.current !== session) return;
      end(session,error.message || 'Не удалось расшифровать запись.');
      showOpenAiLimitAlert(error,t);
    }
  }
  return <View style={{gap:6}}>
    <View style={s.wrap}>
      {phase === 'idle' && <Action compact icon="mic-outline" label="Надиктовать" disabled={disabled} onPress={begin}/>}
      {(phase === 'recording' || phase === 'ready') && <Action compact primary icon="stop-circle-outline" label="Расшифровать" onPress={() => finish(active.current)}/>}
      {phase !== 'idle' && <Action compact icon="close" label="Отмена" onPress={() => end(active.current,'Диктовка отменена.')}/>}
    </View>
    {phase !== 'idle' && phase !== 'ready' && <Text style={s.small}>{t(phase === 'recording' ? 'Идёт запись…' : phase === 'preparing' ? 'Включаю микрофон…' : 'Распознаю речь…')}</Text>}
    {!!message && <Text style={s.small}>{translateStudioMessage(t,message)}</Text>}
    <Text style={s.small}>{t('Кнопка «Расшифровать» отправляет запись в OpenAI по вашему API-ключу.')}</Text>
  </View>;
}
