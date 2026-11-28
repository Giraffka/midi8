import {call} from '../bridge';

let serial = 0;
const endpoint = 'https://api.openai.com/v1/responses';
export async function requestOpenAI(method, params, signal) {
  if (signal?.aborted) throw new DOMException('Aborted','AbortError');
  const id = String(++serial);
  const abort = () => { call('openai.cancel',{id}).catch(() => {}); };
  signal?.addEventListener('abort', abort);
  try {
    const result = await call(method, {...params,id});
    if (signal?.aborted) throw new DOMException('Aborted','AbortError');
    return result;
  } finally {
    signal?.removeEventListener('abort',abort);
  }
}
export function installOpenAIFetch() {
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, options) => {
    if (url !== endpoint) return original(url,options);
    if (options?.method !== 'POST') throw new Error('Unsupported OpenAI request');
    const auth = new Headers(options.headers).get('authorization');
    const result = await requestOpenAI('openai.generate',
      {apiKey:auth?.replace(/^Bearer /i,''), body:options.body}, options.signal);
    return new Response(result.body, {status:result.status,
      headers:result.retryAfter ? {'Retry-After':result.retryAfter} : {}});
  };
}
