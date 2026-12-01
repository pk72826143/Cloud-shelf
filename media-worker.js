'use strict';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function requestChunk(client, id, start, count) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Media request timed out.')); }, 30000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      if (event.data?.byteLength === count) resolve(new Uint8Array(event.data));
      else reject(new Error('Media data unavailable.'));
    };
    client.postMessage({id, start, count}, [channel.port2]);
  });
}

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
  const body = new ReadableStream({
    async pull(controller) {
      const count = Math.min(512 * 1024, end - position + 1);
      if (!count) { controller.close(); return; }
      const chunk = await requestChunk(client, id, position, count);
      controller.enqueue(chunk);
      position += count;
    }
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
