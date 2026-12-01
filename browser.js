'use strict';

(() => {
  let output;
  let downloadName;
  let downloadUrl;
  const base = location.origin;
  const media = new Map();
  const prefix = 'CloudShelf:';
  const appUrl = new URL('.', document.currentScript.src);
  const registration = navigator.serviceWorker?.register(new URL('media-worker.js', appUrl)).catch(() => null);

  // Keep the sessions scoped to the current browser tab.
  function read(key, fallback) {
    try { return sessionStorage.getItem(prefix + key) || fallback; }
    catch { return fallback; }
  }

  function write(key, value) {
    try { sessionStorage.setItem(prefix + key, value); return true; }
    catch { return false; }
  }

  function filePicker() {
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    document.body.append(input);
    function complete(file) {
      input.remove();
      window.uploadSelection(file || null);
    }
    input.onchange = () => complete(input.files[0]);
    input.oncancel = () => complete(null);
    input.click();
  }

  async function destination(name, size) {
    downloadName = name.replace(/[<>:"/\\|?*]/g, '_') || 'download';
    output = null;
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
    const limit = 256 * 1024 ** 2;
    // The native picker avoids buffering large files. Embedded browsers may block it.
    if (size > limit && window.showSaveFilePicker) {
      try {
        const file = await window.showSaveFilePicker({suggestedName:downloadName});
        output = await file.createWritable();
      } catch (error) {
        if (error.name === 'AbortError') return window.destination('cancelled');
      }
    }
    if (!output) {
      if (size > limit) {
        return window.destination('error', 'This browser could not open a save location for files over 256 MB. Open CloudShelf directly in Chrome or Edge and try again.');
      }
      output = [];
    }
    window.destination('ready');
  }

  const fileType = name => ({
    mp4:'video/mp4', m4v:'video/mp4', webm:'video/webm', mkv:'video/x-matroska',
    mov:'video/quicktime', '3gp':'video/3gpp', ts:'video/mp2t', m2ts:'video/mp2t',
    ogv:'video/ogg', avi:'video/x-msvideo', mpg:'video/mpeg', mpeg:'video/mpeg',
    mp3:'audio/mpeg', m4a:'audio/mp4', aac:'audio/aac', flac:'audio/flac',
    wav:'audio/wav', ogg:'audio/ogg', opus:'audio/ogg'
  })[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

  navigator.serviceWorker?.addEventListener('message', event => {
    const {id, start, end, protocol} = event.data || {};
    const port = event.ports[0];
    const source = media.get(id);
    if (event.source !== navigator.serviceWorker.controller || !port || !source || protocol !== 2 ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        end < start || end >= source.file.size) return;
    let stream;
    let timer;
    let remaining = end - start + 1;
    let count = 0;
    const close = () => {
      clearTimeout(timer);
      source.streams.delete(close);
      port.close();
      stream?.destroy();
    };
    const fail = () => {
      port.postMessage(null);
      close();
    };
    const read = () => {
      if (!count) return;
      const bytes = stream.read(count);
      if (!bytes) return;
      clearTimeout(timer);
      const chunk = Uint8Array.from(bytes);
      remaining -= chunk.length;
      count = 0;
      port.postMessage(chunk.buffer, [chunk.buffer]);
      if (!remaining) close();
    };

    try {
      stream = source.file.download({start, end, maxConnections:1, forceHttps:true, manualRead:true});
      source.streams.add(close);
      stream.on('error', fail);
      stream.on('readable', read);
      stream.on('end', () => { if (remaining) fail(); });
      port.onmessage = ({data}) => {
        if (data === 'cancel') return close();
        if (count || !Number.isSafeInteger(data) || data < 1 || data > Math.min(256 * 1024, remaining)) return fail();
        clearTimeout(timer);
        timer = setTimeout(close, 45000);
        count = data;
        read();
      };
    } catch { fail(); }
  });

  async function mediaAvailable() {
    if (navigator.serviceWorker?.controller) return true;
    if (!await registration) return false;
    const worker = navigator.serviceWorker;
    if (worker.controller) return true;
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        worker.removeEventListener('controllerchange', finish);
        resolve(Boolean(worker.controller));
      };
      const timeout = setTimeout(finish, 3000);
      worker.addEventListener('controllerchange', finish);
    });
  }

  function mediaSource(element, file, type) {
    const id = crypto.randomUUID();
    const source = {file, streams:new Set()};
    media.set(id, source);
    element.src = new URL('browser-media/' + id + '?size=' + file.size + '&type=' + encodeURIComponent(type), appUrl);
    return () => {
      media.delete(id);
      for (const close of source.streams) close();
      element.removeAttribute('src');
      element.load();
    };
  }

  async function play(file) {
    const dialog = document.getElementById('preview');
    const body = document.getElementById('previewBody');
    stopThumbnail?.();
    body.textContent = 'Opening stream…';
    let closed = false;
    let release;
    dialog.addEventListener('close', () => { closed = true; release?.(); }, {once:true});
    const available = await mediaAvailable();
    if (closed || !dialog.open) return;
    if (!available) {
      body.textContent = 'Streaming requires service workers over HTTPS. Download the original to watch it in a local player.';
      return;
    }
    const type = fileType(file.name);
    const item = document.createElement(type.startsWith('audio/') ? 'audio' : 'video');
    item.controls = item.tagName === 'AUDIO';
    item.playsInline = true;
    item.preload = 'auto';
    item.onerror = () => {
      if (!closed && dialog.open) body.textContent = 'This video or audio could not play in your browser. Download the original and open it in a compatible player.';
    };
    item.addEventListener('encrypted', () => {
      if (closed) return;
      release?.();
      body.textContent = 'This video requires a licensed player.';
    }, {once:true});
    release = mediaSource(item, file, type);
    body.replaceChildren(item.controls ? item : window.createCloudShelfPlayer(item, dialog));
    item.play().catch(() => {});
  }

  const thumbnailCache = new WeakMap();
  const observed = new Map();
  let pending = [];
  let thumbnailRunning = false;
  let stopThumbnail;

  function paintThumbnail(icon, image) {
    if (!image || !icon.isConnected) return;
    const thumb = document.createElement('img');
    thumb.alt = '';
    thumb.src = image;
    icon.replaceChildren(thumb);
    icon.classList.add('thumbnail');
  }

  async function createThumbnail(file) {
    if (!file.size || !await mediaAvailable()) return null;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const type = fileType(file.name);
    if (!video.canPlayType(type)) return null;
    return new Promise(resolve => {
      const finish = image => {
        stopThumbnail = null;
        clearTimeout(timer);
        video.onloadeddata = null;
        video.onerror = null;
        release();
        resolve(image);
      };
      const timer = setTimeout(() => finish(null), 10000);
      const release = mediaSource(video, file, type);
      stopThumbnail = () => finish(undefined);
      video.onerror = () => finish(null);
      video.addEventListener('encrypted', () => finish(null), {once:true});
      video.onloadeddata = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 144;
          canvas.height = 90;
          const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
          const width = video.videoWidth * scale;
          const height = video.videoHeight * scale;
          canvas.getContext('2d').drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
          finish(canvas.toDataURL('image/jpeg', 0.72));
        } catch { finish(null); }
      };
    });
  }

  async function loadThumbnails() {
    if (thumbnailRunning) return;
    thumbnailRunning = true;
    try {
      while (pending.length && !document.getElementById('preview').open) {
        const [icon, file] = pending.shift();
        if (!icon.isConnected) continue;
        let image = thumbnailCache.get(file);
        if (image === undefined) {
          image = await createThumbnail(file).catch(() => null);
          if (image !== undefined) thumbnailCache.set(file, image);
          else pending.unshift([icon, file]);
        }
        paintThumbnail(icon, image);
      }
    } finally {
      thumbnailRunning = false;
    }
  }

  document.getElementById('preview').addEventListener('close', loadThumbnails);

  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting || !observed.has(target)) continue;
      pending.push([target, observed.get(target)]);
      observer.unobserve(target);
      observed.delete(target);
    }
    loadThumbnails();
  });

  function serverUrl(value) {
    const target = value ? new URL(value) : new URL(base);
    if (target.origin !== base) throw new Error('Use this website’s own companion server.');
    return base;
  }

  window.CloudShelf = {
    web:true,
    loadSessions: () => read('accounts', '[]'),
    saveSessions: value => write('accounts', value),
    loadSettings: () => read('settings', '{}'),
    saveSettings: value => write('settings', value),
    pickUpload: filePicker,
    pickDownload: destination,
    async writeDownload(part) {
      try {
        if (Array.isArray(output)) output.push(part);
        else await output.write(part);
        return true;
      } catch { return false; }
    },
    async finishDownload(success) {
      const stream = output;
      output = null;
      if (!stream) return false;
      try {
        if (Array.isArray(stream)) {
          if (!success) return false;
          downloadUrl = URL.createObjectURL(new Blob(stream));
          const link = document.createElement('a');
          link.download = downloadName;
          link.href = downloadUrl;
          link.textContent = 'Save file';
          return link;
        } else if (success) await stream.close();
        else await stream.abort();
        return success;
      } catch { return false; }
    },
    copy: value => navigator.clipboard?.writeText(value).catch(() => prompt('Copy this link or embed code', value)),
    share(value) {
      if (navigator.share) navigator.share({text:value}).catch(() => {});
      else this.copy(value);
    },
    async publicLink(server, key, body) {
      try {
        const response = await fetch(serverUrl(server) + '/v1/shares', {method:'POST',
          headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json'}, body});
        window.shareResult(response.ok ? await response.json() : null);
      } catch { window.shareResult(null); }
    },
    serverUpload(server, key, file, signal, onProgress, onCommit) {
      return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('PUT', serverUrl(server) + '/v1/uploads?name=' + encodeURIComponent(file.name));
        request.setRequestHeader('Authorization', 'Bearer ' + key);
        request.setRequestHeader('Content-Type', 'application/octet-stream');
        request.responseType = 'json';
        request.upload.onprogress = event => onProgress(event.loaded);
        request.upload.onload = onCommit;
        const abort = () => request.abort();
        signal.addEventListener('abort', abort, {once:true});
        request.onloadend = () => signal.removeEventListener('abort', abort);
        request.onload = () => {
          if (request.status >= 200 && request.status < 300 && request.response?.account) resolve(request.response);
          else reject(new Error(request.response?.error || 'Companion server upload failed.'));
        };
        request.onerror = () => reject(new Error('Could not reach the companion server.'));
        request.onabort = () => reject(signal.reason);
        request.send(file);
      });
    },
    play,
    resetThumbnails() {
      observer.disconnect();
      observed.clear();
      pending = [];
    },
    observeThumbnail(icon, file) {
      observed.set(icon, file);
      observer.observe(icon);
    }
  };
})();
