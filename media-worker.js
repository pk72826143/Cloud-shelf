'use strict';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function responseFor(event, url, id) {
  const client = await self.clients.get(event.clientId);
  const size = Number(url.searchParams.get('size'));
  const type = url.searchParams.get('type') || '';
  if (!client || !Number.isSafeInteger(size) || size <= 0 || !/^(video|audio)\/[a-z0-9-]+$/.test(type)) return new Response(null, {status:404});
  const range = event.request.headers.get('Range');
  const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  let position = !match ? 0 : match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (range && (!match || (!match[1] && !match[2]) || end < position || position >= size)) {
    return new Response(null, {status:416, headers:{'Content-Range':'bytes */' + size}});
  }
  const length = end - position + 1;
  const channel = new MessageChannel();
  const port = channel.port1;
  let cancelled = false;
  let pending;
  function close() {
    cancelled = true;
    port.postMessage('cancel');
    port.close();
    pending?.(null);
  }
  client.postMessage({id, start:position, end, protocol:2}, [channel.port2]);

  let first = true;
  const body = new ReadableStream({
    async pull(controller) {
      if (cancelled) return;
      if (position > end) {
        controller.close();
        close();
        return;
      }
      const count = Math.min((first ? 64 : 256) * 1024, end - position + 1);
      first = false;
      try {
        const bytes = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => pending(null), 30000);
          pending = data => {
            clearTimeout(timer);
            port.onmessage = null;
            pending = null;
            if (data?.byteLength === count) resolve(new Uint8Array(data));
            else reject(new Error('MEGA media data unavailable.'));
          };
          port.onmessage = event => pending(event.data);
          port.postMessage(count);
        });
        if (cancelled) return;
        position += bytes.length;
        controller.enqueue(bytes);
        if (position > end) {
          controller.close();
          close();
        }
      } catch (error) {
        if (cancelled) return;
        controller.error(error);
        close();
      }
    },
    cancel: close
  });
  return new Response(body, {status:range ? 206 : 200, headers:{
    'Content-Type':type, 'Content-Length':String(length), 'Accept-Ranges':'bytes', 'Cache-Control':'no-store',
    ...(range ? {'Content-Range':'bytes ' + position + '-' + end + '/' + size} : {})
  }});
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const prefix = new URL('browser-media/', self.registration.scope).pathname;
  const id = url.pathname.startsWith(prefix) && url.pathname.slice(prefix.length);
  if (url.origin === self.location.origin && id && /^[a-f0-9-]{36}$/.test(id) && event.request.method === 'GET') {
    event.respondWith(responseFor(event, url, id));
  }
});
