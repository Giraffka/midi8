const edge = window.chrome?.webview;
const pending = new Map();
let nextRequest = 0;

if (edge) edge.addEventListener('message', ({data}) => {
  if (data.event) {
    window.midi8HostEvent?.(data.event, data.value);
    return;
  }
  const request = pending.get(data.id);
  if (!request) return;
  pending.delete(data.id);
  if (data.error) request.reject(new Error(data.error));
  else request.resolve(data.value);
});

export function call(method, params = {}) {
  if (edge) return new Promise((resolve, reject) => {
    const id = ++nextRequest;
    pending.set(id, {resolve, reject});
    try { edge.postMessage({id, method, params}); }
    catch (error) { pending.delete(id); reject(error); }
  });
  const channel = window.webkit?.messageHandlers?.midi8;
  if (!channel) return Promise.reject(new Error('Нет соединения с плагином midi8.'));
  return channel.postMessage({method, params});
}

const listeners = new Map();
export function on(event, listener) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  const handlers = listeners.get(event);
  handlers.add(listener);
  return () => handlers.delete(listener);
}

window.midi8HostEvent = (event, value) => {
  for (const listener of listeners.get(event) || []) listener(value);
};
