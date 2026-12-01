'use strict';

(() => {
  let chosen;
  let position = 0;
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
      chosen = file || null;
      position = 0;
      window.uploadSelection(file ? {name:file.name, size:file.size} : null);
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
    if (window.showSaveFilePicker) {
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

  navigator.serviceWorker?.addEventListener('message', async event => {
    const {id, start, count} = event.data || {};
    const reply = event.ports[0];
    const source = media.get(id);
    if (event.source !== navigator.serviceWorker.controller || !reply || !source ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 ||
        count < 1 || count > 512 * 1024 || start + count > source.size) return;
    try {
      const bytes = await source.downloadBuffer({start, end:start + count - 1, maxConnections:1, forceHttps:true});
      const chunk = Uint8Array.from(bytes);
      if (chunk.length !== count) throw new Error();
      reply.postMessage(chunk.buffer, [chunk.buffer]);
    } catch { reply.postMessage(null); }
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
    media.set(id, file);
    element.src = new URL('browser-media/' + id + '?size=' + file.size + '&type=' + encodeURIComponent(type), appUrl);
    return () => {
      media.delete(id);
      element.removeAttribute('src');
      element.load();
    };
  }

  async function play(file) {
    const dialog = document.getElementById('preview');
    const body = document.getElementById('previewBody');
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
    item.controls = true;
    item.playsInline = true;
    item.onerror = () => {
      if (!closed && dialog.open) body.textContent = 'This video or audio could not play in your browser. Download the original and open it in a compatible player.';
    };
    item.addEventListener('encrypted', () => {
      if (closed) return;
      release?.();
      body.textContent = 'This video requires a licensed player.';
    }, {once:true});
    release = mediaSource(item, file, type);
    body.replaceChildren(item);
    item.play().catch(() => {});
  }

  const thumbnailCache = new WeakMap();
  const observed = new Map();
  let pending = [];
  let thumbnailRunning = false;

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
        clearTimeout(timer);
        video.onloadeddata = null;
        video.onerror = null;
        release();
        resolve(image);
      };
      const timer = setTimeout(() => finish(null), 10000);
      const release = mediaSource(video, file, type);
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
      while (pending.length) {
        const [icon, file] = pending.shift();
        if (!icon.isConnected) continue;
        let image = thumbnailCache.get(file);
        if (image === undefined) {
          image = await createThumbnail(file).catch(() => null);
          thumbnailCache.set(file, image);
        }
        paintThumbnail(icon, image);
      }
    } finally {
      thumbnailRunning = false;
    }
  }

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
    async readUpload() {
      if (!chosen || position >= chosen.size) return null;
      const chunk = new Uint8Array(await chosen.slice(position, position + 65536).arrayBuffer());
      position += chunk.length;
      let value = '';
      for (let offset = 0; offset < chunk.length; offset += 8192) {
        value += String.fromCharCode(...chunk.subarray(offset, offset + 8192));
      }
      return btoa(value);
    },
    finishUpload() { chosen = null; position = 0; },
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
          document.body.append(link);
          link.click();
          link.remove();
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
    async serverUpload(server, key, name) {
      try {
        const result = await new Promise((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open('PUT', serverUrl(server) + '/v1/uploads?name=' + encodeURIComponent(name));
          request.setRequestHeader('Authorization', 'Bearer ' + key);
          request.setRequestHeader('Content-Type', 'application/octet-stream');
          request.responseType = 'json';
          request.upload.onprogress = event => window.serverUploadProgress(event.loaded, event.total);
          request.onload = () => resolve(request.response);
          request.onerror = reject;
          request.onabort = reject;
          request.send(chosen);
        });
        window.serverUploadResult(result);
      } catch { window.serverUploadResult(null); }
      finally { this.finishUpload(); }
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
