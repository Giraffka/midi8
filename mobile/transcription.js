import {fetch as expoFetch} from 'expo/fetch';
import {File} from 'expo-file-system';
import {openAiError} from './engine';

export async function transcribeRecording({uri,apiKey,signal}) {
  if (!apiKey?.trim()) throw new Error('Введите личный ключ OpenAI для диктовки.');
  if (!uri) throw new Error('Запись не найдена. Попробуйте ещё раз.');
  const file=new File(uri);
  if (!file.exists || !file.size) throw new Error('Запись пуста. Запишите фразу ещё раз.');
  if (file.size>25_000_000) throw new Error('Запись больше 25 МБ. Запишите более короткую фразу.');
  const body=new FormData();
  body.append('file',file);
  body.append('model','gpt-transcribe');
  const request=new AbortController();
  const abort=()=>request.abort();
  if (signal?.aborted) throw new Error('Диктовка отменена.');
  signal?.addEventListener('abort',abort);
  const timer=setTimeout(abort,90000);
  let response,data;
  try {
    response=await expoFetch('https://api.openai.com/v1/audio/transcriptions',{
      method:'POST',headers:{Authorization:'Bearer '+apiKey.trim()},body,
      redirect:'error',credentials:'omit',signal:request.signal
    });
    data=await response.json().catch(()=>null);
  } catch {
    if (signal?.aborted) throw new Error('Диктовка отменена.');
    if (request.signal.aborted) throw new Error('Истекло время ожидания ответа OpenAI.');
    throw new Error('Не удалось отправить запись. Проверьте подключение к интернету.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
  if (signal?.aborted) throw new Error('Диктовка отменена.');
  if (request.signal.aborted) throw new Error('Истекло время ожидания ответа OpenAI.');
  if (!response.ok) {
    const apiError=openAiError(response.status,data?.error,response.headers.get('Retry-After'));
    if (apiError.code) throw apiError;
    if (response.status===400) throw new Error('OpenAI не смог обработать запись. Запишите фразу ещё раз.');
    if (response.status===404) throw new Error('Модель распознавания недоступна в вашем проекте OpenAI.');
    if (response.status===413) throw new Error('Запись слишком велика. Запишите более короткую фразу.');
    throw apiError;
  }
  const text=typeof data?.text==='string' ? data.text.trim() : '';
  if (!text) throw new Error('Речь не распознана. Попробуйте ещё раз.');
  return text;
}
